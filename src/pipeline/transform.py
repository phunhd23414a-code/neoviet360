"""Star Schema & analytical aggregation transform layer for NeoViet360."""

from __future__ import annotations

import logging
from typing import Any

import numpy as np
import pandas as pd

from src.config import CATEGORY_METADATA, EXPENSE_CATEGORIES, HOLIDAY_MONTHS

LOGGER = logging.getLogger(__name__)


def build_star_schema(
    users: pd.DataFrame,
    accounts: pd.DataFrame,
    budgets: pd.DataFrame,
    transactions: pd.DataFrame,
) -> dict[str, Any]:
    """Build Star Schema dimension/fact DataFrames and analytical reporting tables."""
    tx = transactions.copy()
    tx["created_at"] = pd.to_datetime(tx["created_at"], utc=True)
    tx["tx_date"] = tx["created_at"].dt.date
    tx["date_key"] = tx["created_at"].dt.strftime("%Y%m%d").astype(int)
    tx["month_str"] = tx["created_at"].dt.strftime("%Y-%m")
    tx["month_key"] = (tx["date_key"] // 100) * 100 + 1
    tx["year"] = tx["created_at"].dt.year.astype(int)
    tx["month"] = tx["created_at"].dt.month.astype(int)
    tx["day_of_week"] = tx["created_at"].dt.dayofweek.astype(int)  # 0=Mon..6=Sun
    tx["is_weekend"] = tx["day_of_week"] >= 5

    # --- Dimensions ---
    min_date = tx["created_at"].min().normalize()
    max_date = tx["created_at"].max().normalize()
    cal = pd.date_range(min_date, max_date, freq="D", tz="UTC")
    dim_date = pd.DataFrame(
        {
            "date_key": cal.strftime("%Y%m%d").astype(int),
            "full_date": cal.date,
            "year": cal.year.astype(int),
            "quarter": cal.quarter.astype(int),
            "month": cal.month.astype(int),
            "week": cal.isocalendar().week.astype(int).values,
            "day_of_week": cal.dayofweek.astype(int),
            "is_weekend": (cal.dayofweek >= 5),
            "is_holiday_season": cal.month.isin(HOLIDAY_MONTHS),
            "is_month_start": cal.is_month_start,
            "is_month_end": cal.is_month_end,
        }
    )

    dim_user = users.copy().reset_index(drop=True)
    dim_user["user_key"] = np.arange(1, len(dim_user) + 1, dtype=int)
    dim_user["created_date"] = pd.to_datetime(dim_user["created_at"], utc=True).dt.date
    dim_user["cohort_month"] = pd.to_datetime(dim_user["created_at"], utc=True).dt.strftime("%Y-%m")
    dim_user["income_segment"] = pd.cut(
        dim_user["income_monthly"],
        bins=[0, 20_000_000, 45_000_000, float("inf")],
        labels=["MASS", "AFFLUENT", "PREMIER"],
    ).astype(str)

    dim_account = accounts.copy().reset_index(drop=True)
    dim_account["account_key"] = np.arange(1, len(dim_account) + 1, dtype=int)

    cat_rows = []
    for idx, (cat_name, meta) in enumerate(CATEGORY_METADATA.items(), start=1):
        cat_rows.append(
            {
                "category_key": idx,
                "category_name": cat_name,
                "label_vi": meta["label_vi"],
                "label_en": meta["label_en"],
                "category_group": meta["group"],
                "is_income": bool(meta["is_income"]),
                "is_expense": bool(meta["is_expense"]),
            }
        )
    dim_category = pd.DataFrame(cat_rows)

    # --- Facts ---
    user_key_map = dict(zip(dim_user["id"], dim_user["user_key"]))
    acc_key_map = dict(zip(dim_account["id"], dim_account["account_key"]))
    cat_key_map = dict(zip(dim_category["category_name"], dim_category["category_key"]))

    fact_transaction = pd.DataFrame(
        {
            "transaction_key": np.arange(1, len(tx) + 1, dtype=int),
            "transaction_id": tx["id"].values,
            "user_key": tx["user_id"].map(user_key_map).astype(int).values,
            "user_id": tx["user_id"].values,
            "date_key": tx["date_key"].values,
            "month_key": tx["month_key"].values,
            "month_str": tx["month_str"].values,
            "account_key": tx["account_id"].map(acc_key_map).astype(int).values,
            "category_key": tx["category"].map(cat_key_map).astype(int).values,
            "category": tx["category"].values,
            "amount_original": tx["amount"].values,
            "amount_vnd": tx["amount_vnd"].values,
            "currency": tx["currency"].values,
            "transaction_type": tx["type"].values,
            "transaction_status": tx["status"].values,
            "is_recurring": tx["is_recurring"].values,
            "is_anomaly_true": tx["is_anomaly_true"].values,
            "anomaly_reason": tx["anomaly_reason"].values,
            "source_created_at": tx["created_at"].values,
        }
    )

    completed = fact_transaction[fact_transaction["transaction_status"] == "COMPLETED"].copy()
    completed["income_vnd"] = np.where(completed["transaction_type"] == "INCOME", completed["amount_vnd"], 0.0)
    completed["expense_vnd"] = np.where(completed["transaction_type"] == "EXPENSE", completed["amount_vnd"], 0.0)

    fact_daily_cashflow = (
        completed.groupby(["user_key", "date_key"], as_index=False)
        .agg(
            total_income=("income_vnd", "sum"),
            total_expense=("expense_vnd", "sum"),
            transaction_count=("transaction_key", "count"),
        )
    )
    fact_daily_cashflow["net_cashflow"] = fact_daily_cashflow["total_income"] - fact_daily_cashflow["total_expense"]

    fact_monthly_spending = (
        completed.groupby(["user_key", "user_id", "month_key", "month_str"], as_index=False)
        .agg(
            total_income=("income_vnd", "sum"),
            total_expense=("expense_vnd", "sum"),
            transaction_count=("transaction_key", "count"),
        )
    )
    fact_monthly_spending["net_cashflow"] = (
        fact_monthly_spending["total_income"] - fact_monthly_spending["total_expense"]
    )
    fact_monthly_spending["saving_rate"] = np.where(
        fact_monthly_spending["total_income"] > 0,
        (fact_monthly_spending["net_cashflow"] / fact_monthly_spending["total_income"]).round(4),
        np.nan,
    )

    # --- Analytical Aggregates ---
    # 1. Platform-wide monthly spending (18 months)
    monthly_df = (
        fact_monthly_spending.groupby("month_str", as_index=False)
        .agg(
            total_income=("total_income", "sum"),
            total_expense=("total_expense", "sum"),
            net_cashflow=("net_cashflow", "sum"),
            transaction_count=("transaction_count", "sum"),
            active_users=("user_key", "nunique"),
        )
        .sort_values("month_str")
    )
    monthly_spending: list[dict[str, Any]] = []
    for row in monthly_df.itertuples(index=False):
        m_num = int(row.month_str.split("-")[1])
        sr = round(100.0 * row.net_cashflow / row.total_income, 2) if row.total_income > 0 else 0.0
        monthly_spending.append(
            {
                "month": row.month_str,
                "total_income": round(float(row.total_income), 0),
                "total_expense": round(float(row.total_expense), 0),
                "net_cashflow": round(float(row.net_cashflow), 0),
                "saving_rate_pct": sr,
                "transaction_count": int(row.transaction_count),
                "active_users": int(row.active_users),
                "is_holiday_season": m_num in HOLIDAY_MONTHS,
            }
        )

    # 2. Budget variance (user-month-category actual vs budget)
    expenses = completed[completed["transaction_type"] == "EXPENSE"].copy()
    user_month_cat = (
        expenses.groupby(["user_id", "month_str", "category"], as_index=False)
        .agg(actual_vnd=("amount_vnd", "sum"), tx_count=("transaction_key", "count"))
    )
    # Count active user-months per user so total budget compares accurately over active periods
    user_active_months = (
        fact_monthly_spending.groupby("user_id", as_index=False)["month_str"]
        .nunique()
        .rename(columns={"month_str": "active_months"})
    )
    budget_merged = user_month_cat.merge(
        budgets[["user_id", "category", "monthly_limit_vnd"]],
        on=["user_id", "category"],
        how="left",
    )
    budget_merged["is_over_budget"] = budget_merged["actual_vnd"] > budget_merged["monthly_limit_vnd"]
    budget_merged["variance_vnd"] = budget_merged["actual_vnd"] - budget_merged["monthly_limit_vnd"]

    user_budget_rate = (
        budget_merged.groupby("user_id", as_index=False)
        .agg(
            months_categories_checked=("is_over_budget", "count"),
            over_budget_events=("is_over_budget", "sum"),
        )
    )
    user_budget_rate["budget_violation_rate"] = (
        user_budget_rate["over_budget_events"] / user_budget_rate["months_categories_checked"].clip(lower=1)
    ).round(4)

    # 3. Category breakdown (with budget comparison)
    cat_actual = (
        expenses.groupby("category", as_index=False)
        .agg(
            total_amount=("amount_vnd", "sum"),
            tx_count=("transaction_key", "count"),
            avg_amount=("amount_vnd", "mean"),
        )
    )
    cat_budget_total = (
        budgets.merge(user_active_months, on="user_id", how="inner")
        .assign(total_budget_vnd=lambda d: d["monthly_limit_vnd"] * d["active_months"])
        .groupby("category", as_index=False)["total_budget_vnd"]
        .sum()
    )
    cat_df = cat_actual.merge(cat_budget_total, on="category", how="left").sort_values("total_amount", ascending=False)
    total_exp_all = float(cat_df["total_amount"].sum())

    category_breakdown: list[dict[str, Any]] = []
    for row in cat_df.itertuples(index=False):
        meta = CATEGORY_METADATA.get(row.category, {"label_vi": row.category, "label_en": row.category, "group": "OTHER"})
        budget_amt = float(row.total_budget_vnd) if pd.notna(row.total_budget_vnd) else 0.0
        variance_pct = round(100.0 * (row.total_amount - budget_amt) / budget_amt, 2) if budget_amt > 0 else 0.0
        if variance_pct > 10.0:
            status = "OVER_BUDGET"
        elif variance_pct > -5.0:
            status = "NEAR_LIMIT"
        else:
            status = "ON_TRACK"
        category_breakdown.append(
            {
                "category": row.category,
                "label_vi": str(meta["label_vi"]),
                "label_en": str(meta["label_en"]),
                "group": str(meta["group"]),
                "total_amount": round(float(row.total_amount), 0),
                "tx_count": int(row.tx_count),
                "share_pct": round(100.0 * float(row.total_amount) / max(1.0, total_exp_all), 2),
                "avg_amount": round(float(row.avg_amount), 0),
                "budget_amount": round(budget_amt, 0),
                "variance_pct": variance_pct,
                "status": status,
            }
        )

    # 4. Multi-currency FX breakdown
    fx_df = (
        completed.groupby("currency", as_index=False)
        .agg(tx_count=("transaction_key", "count"), volume_vnd=("amount_vnd", "sum"))
        .sort_values("volume_vnd", ascending=False)
    )
    total_vol_all = float(fx_df["volume_vnd"].sum())
    fx_breakdown: list[dict[str, Any]] = []
    for row in fx_df.itertuples(index=False):
        fx_breakdown.append(
            {
                "currency": row.currency,
                "tx_count": int(row.tx_count),
                "volume_vnd": round(float(row.volume_vnd), 0),
                "share_pct": round(100.0 * float(row.volume_vnd) / max(1.0, total_vol_all), 2),
            }
        )

    # 5. Cohort retention matrix (months 0..5)
    all_months_sorted = sorted(monthly_df["month_str"].unique().tolist())
    month_to_idx = {m: i for i, m in enumerate(all_months_sorted)}
    user_cohort_map = dict(zip(dim_user["id"], dim_user["cohort_month"]))
    active_user_months = fact_monthly_spending[["user_id", "month_str"]].drop_duplicates().copy()
    active_user_months["cohort"] = active_user_months["user_id"].map(user_cohort_map)
    active_user_months["month_offset"] = (
        active_user_months["month_str"].map(month_to_idx) - active_user_months["cohort"].map(month_to_idx)
    )

    cohorts = sorted(dim_user["cohort_month"].unique().tolist())[:6]
    offsets = [0, 1, 2, 3, 4, 5]
    retention_matrix: list[list[float]] = []
    cohort_sizes: list[int] = []
    for cohort in cohorts:
        c_users = dim_user[dim_user["cohort_month"] == cohort]["id"].nunique()
        cohort_sizes.append(int(c_users))
        c_subset = active_user_months[active_user_months["cohort"] == cohort]
        row_pcts: list[float] = []
        for off in offsets:
            retained = c_subset[c_subset["month_offset"] == off]["user_id"].nunique()
            row_pcts.append(round(100.0 * retained / max(1, c_users), 1))
        retention_matrix.append(row_pcts)

    cohort_retention = {
        "cohorts": cohorts,
        "cohort_sizes": cohort_sizes,
        "months": offsets,
        "matrix": retention_matrix,
    }

    # 6. Recurring summary
    rec_exp = expenses[expenses["is_recurring"]]
    recurring_summary = {
        "recurring_tx_count": int(len(rec_exp)),
        "recurring_volume_vnd": round(float(rec_exp["amount_vnd"].sum()), 0),
        "recurring_share_of_expense_pct": round(100.0 * float(rec_exp["amount_vnd"].sum()) / max(1.0, total_exp_all), 2),
        "avg_recurring_per_user_month_vnd": round(
            float(rec_exp["amount_vnd"].sum()) / max(1, len(fact_monthly_spending)), 0
        ),
    }

    # 7. Weekend vs Weekday & Holiday vs Regular lift (useful for BA insights)
    exp_with_cal = expenses.copy()
    exp_dt = pd.to_datetime(exp_with_cal["source_created_at"], utc=True)
    exp_with_cal["tx_date_col"] = exp_dt.dt.date
    exp_with_cal["is_weekend"] = exp_dt.dt.dayofweek >= 5
    exp_with_cal["is_holiday"] = exp_dt.dt.month.isin(HOLIDAY_MONTHS)
    daily_exp_wk = exp_with_cal.groupby(["tx_date_col", "is_weekend"], as_index=False)["amount_vnd"].sum()
    wknd_daily = float(daily_exp_wk[daily_exp_wk["is_weekend"]]["amount_vnd"].mean())
    wkdy_daily = float(daily_exp_wk[~daily_exp_wk["is_weekend"]]["amount_vnd"].mean())
    weekend_lift_pct = round(100.0 * (wknd_daily - wkdy_daily) / max(1.0, wkdy_daily), 1)

    hol_months = monthly_df[monthly_df["month_str"].str.split("-").str[1].astype(int).isin(HOLIDAY_MONTHS)]
    reg_months = monthly_df[~monthly_df["month_str"].str.split("-").str[1].astype(int).isin(HOLIDAY_MONTHS)]
    holiday_lift_pct = round(
        100.0 * (float(hol_months["total_expense"].mean()) - float(reg_months["total_expense"].mean()))
        / max(1.0, float(reg_months["total_expense"].mean())),
        1,
    )

    # 8. Platform Summary KPIs
    total_income_vnd = float(completed["income_vnd"].sum())
    total_expense_vnd = float(completed["expense_vnd"].sum())
    net_cashflow_vnd = total_income_vnd - total_expense_vnd
    avg_saving_rate_pct = round(100.0 * net_cashflow_vnd / max(1.0, total_income_vnd), 2)
    fx_non_vnd_vol = float(completed[completed["currency"] != "VND"]["amount_vnd"].sum())
    fx_volume_pct = round(100.0 * fx_non_vnd_vol / max(1.0, total_vol_all), 2)
    overrun_users_pct = round(
        100.0 * float((user_budget_rate["budget_violation_rate"] >= 0.35).mean()), 1
    )

    summary_kpis = {
        "total_income_vnd": round(total_income_vnd, 0),
        "total_expense_vnd": round(total_expense_vnd, 0),
        "net_cashflow_vnd": round(net_cashflow_vnd, 0),
        "avg_saving_rate_pct": avg_saving_rate_pct,
        "total_transactions": int(len(fact_transaction)),
        "active_users": int(fact_monthly_spending["user_key"].nunique()),
        "fx_volume_pct": fx_volume_pct,
        "budget_overrun_users_pct": overrun_users_pct,
        "weekend_spend_lift_pct": weekend_lift_pct,
        "holiday_spend_lift_pct": holiday_lift_pct,
    }

    LOGGER.info(
        "Built Star Schema: dim_date=%d, dim_user=%d, dim_account=%d, dim_category=%d, fact_transaction=%d, fact_monthly=%d",
        len(dim_date),
        len(dim_user),
        len(dim_account),
        len(dim_category),
        len(fact_transaction),
        len(fact_monthly_spending),
    )

    return {
        "dim_date": dim_date,
        "dim_user": dim_user,
        "dim_account": dim_account,
        "dim_category": dim_category,
        "fact_transaction": fact_transaction,
        "fact_daily_cashflow": fact_daily_cashflow,
        "fact_monthly_spending": fact_monthly_spending,
        "monthly_spending": monthly_spending,
        "category_breakdown": category_breakdown,
        "fx_breakdown": fx_breakdown,
        "cohort_retention": cohort_retention,
        "budget_variance": user_budget_rate,
        "recurring_summary": recurring_summary,
        "summary_kpis": summary_kpis,
    }
