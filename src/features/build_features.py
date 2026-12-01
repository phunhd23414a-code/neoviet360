"""Leak-free feature engineering for NeoViet360 Machine Learning models.

Provides three clean feature builders:
  1. build_forecasting_features: strictly lagged user-month time-series panel (zero future leakage)
  2. build_anomaly_features: transaction-level behavioral & statistical risk features
  3. build_segmentation_features: user-level financial persona features
"""

from __future__ import annotations

import logging
import math
from typing import Any

import numpy as np
import pandas as pd

from src.config import HOLIDAY_MONTHS

LOGGER = logging.getLogger(__name__)

FORECAST_FEATURE_COLS: list[str] = [
    "lag_1m_expense",
    "lag_2m_expense",
    "lag_3m_expense",
    "rolling_3m_mean_expense",
    "rolling_3m_std_expense",
    "lag_1m_income",
    "lag_1m_tx_count",
    "lag_1m_weekend_ratio",
    "lag_1m_recurring_ratio",
    "lag_1m_category_entropy",
    "month_sin",
    "month_cos",
    "is_holiday_month",
    "user_income_monthly",
]

ANOMALY_FEATURE_COLS: list[str] = [
    "log_amount",
    "tx_hour",
    "is_late_night",
    "is_weekend",
    "is_fx",
    "user_cat_zscore",
    "ratio_to_user_mean",
    "ratio_to_cat_mean",
    "unexpected_fx_score",
    "hours_since_prev_tx",
]

SEGMENTATION_FEATURE_COLS: list[str] = [
    "avg_monthly_income",
    "avg_monthly_expense",
    "saving_rate",
    "tx_frequency_monthly",
    "avg_tx_amount",
    "category_diversity",
    "budget_violation_rate",
    "fx_ratio",
]


def _shannon_entropy(values: np.ndarray) -> float:
    total = float(np.sum(values))
    if total <= 0.0:
        return 0.0
    probs = values / total
    probs = probs[probs > 0]
    return float(-np.sum(probs * np.log2(probs)))


def build_forecasting_features(
    transactions: pd.DataFrame,
    users: pd.DataFrame,
    train_months_count: int = 14,
) -> dict[str, Any]:
    """Build strictly leak-free user-month features for next-month spending forecasting.

    All lag and rolling features for month `t` use strictly past observations (`<= t - 1`).
    """
    tx = transactions[transactions["status"] == "COMPLETED"].copy()
    tx["created_at"] = pd.to_datetime(tx["created_at"], utc=True)
    tx["month_str"] = tx["created_at"].dt.strftime("%Y-%m")
    tx["is_weekend"] = tx["created_at"].dt.dayofweek >= 5
    tx["is_expense"] = tx["type"] == "EXPENSE"
    tx["is_income"] = tx["type"] == "INCOME"

    # Aggregate user-month totals
    tx["exp_vnd"] = np.where(tx["is_expense"], tx["amount_vnd"], 0.0)
    tx["inc_vnd"] = np.where(tx["is_income"], tx["amount_vnd"], 0.0)
    tx["wknd_exp_vnd"] = np.where(tx["is_expense"] & tx["is_weekend"], tx["amount_vnd"], 0.0)
    tx["rec_exp_vnd"] = np.where(tx["is_expense"] & tx["is_recurring"], tx["amount_vnd"], 0.0)

    monthly = (
        tx.groupby(["user_id", "month_str"], as_index=False)
        .agg(
            total_expense=("exp_vnd", "sum"),
            total_income=("inc_vnd", "sum"),
            wknd_expense=("wknd_exp_vnd", "sum"),
            rec_expense=("rec_exp_vnd", "sum"),
            tx_count=("id", "count"),
        )
        .sort_values(["user_id", "month_str"])
        .reset_index(drop=True)
    )

    # Category entropy per user-month (for expense transactions)
    exp_cat = (
        tx[tx["is_expense"]]
        .groupby(["user_id", "month_str", "category"], as_index=False)["amount_vnd"]
        .sum()
    )
    entropy_df = (
        exp_cat.groupby(["user_id", "month_str"])["amount_vnd"]
        .apply(lambda s: _shannon_entropy(s.to_numpy(dtype=float)))
        .reset_index(name="category_entropy")
    )

    panel = monthly.merge(entropy_df, on=["user_id", "month_str"], how="left")
    panel["category_entropy"] = panel["category_entropy"].fillna(0.0)
    panel["weekend_spend_ratio"] = np.where(
        panel["total_expense"] > 0, panel["wknd_expense"] / panel["total_expense"], 0.0
    )
    panel["recurring_ratio"] = np.where(
        panel["total_expense"] > 0, panel["rec_expense"] / panel["total_expense"], 0.0
    )

    user_inc = users[["id", "income_monthly"]].rename(
        columns={"id": "user_id", "income_monthly": "user_income_monthly"}
    )
    panel = panel.merge(user_inc, on="user_id", how="left")
    panel["user_income_monthly"] = panel["user_income_monthly"].fillna(panel["total_income"])

    # Sort strictly by user_id, month_str and compute PAST-ONLY lag/rolling features
    panel = panel.sort_values(["user_id", "month_str"]).reset_index(drop=True)
    grp = panel.groupby("user_id", sort=False)

    panel["lag_1m_expense"] = grp["total_expense"].shift(1)
    panel["lag_2m_expense"] = grp["total_expense"].shift(2)
    panel["lag_3m_expense"] = grp["total_expense"].shift(3)

    # Rolling 3m statistics strictly on past months (t-1, t-2, t-3)
    panel["rolling_3m_mean_expense"] = (
        panel[["lag_1m_expense", "lag_2m_expense", "lag_3m_expense"]].mean(axis=1)
    )
    panel["rolling_3m_std_expense"] = (
        panel[["lag_1m_expense", "lag_2m_expense", "lag_3m_expense"]].std(axis=1, ddof=0)
    )

    panel["lag_1m_income"] = grp["total_income"].shift(1)
    panel["lag_1m_tx_count"] = grp["tx_count"].shift(1)
    panel["lag_1m_weekend_ratio"] = grp["weekend_spend_ratio"].shift(1)
    panel["lag_1m_recurring_ratio"] = grp["recurring_ratio"].shift(1)
    panel["lag_1m_category_entropy"] = grp["category_entropy"].shift(1)

    # Known calendar features for target month t (no future target leakage)
    month_num = panel["month_str"].str.split("-").str[1].astype(int)
    panel["month_num"] = month_num
    panel["month_sin"] = np.sin(2.0 * math.pi * month_num / 12.0)
    panel["month_cos"] = np.cos(2.0 * math.pi * month_num / 12.0)
    panel["is_holiday_month"] = month_num.isin(HOLIDAY_MONTHS).astype(int)

    panel["target_expense"] = panel["total_expense"]

    # Drop warmup rows lacking 3-month history
    modeling_df = panel.dropna(subset=FORECAST_FEATURE_COLS + ["target_expense"]).copy()

    all_months = sorted(panel["month_str"].unique().tolist())
    split_idx = min(max(4, train_months_count), max(4, len(all_months) - 1))
    train_months = set(all_months[:split_idx])
    test_months = set(all_months[split_idx:])

    train_df = modeling_df[modeling_df["month_str"].isin(train_months)].copy()
    test_df = modeling_df[modeling_df["month_str"].isin(test_months)].copy()

    if len(train_df) > 0 and len(test_df) > 0:
        assert train_df["month_str"].max() < test_df["month_str"].min(), (
            "Temporal leakage detected: train max month >= test min month"
        )

    LOGGER.info(
        "Built forecasting features: total=%d rows, train=%d (%s..%s), test=%d (%s..%s)",
        len(modeling_df),
        len(train_df),
        train_df["month_str"].min() if len(train_df) else "N/A",
        train_df["month_str"].max() if len(train_df) else "N/A",
        len(test_df),
        test_df["month_str"].min() if len(test_df) else "N/A",
        test_df["month_str"].max() if len(test_df) else "N/A",
    )

    return {
        "panel": panel,
        "modeling_df": modeling_df,
        "train_df": train_df,
        "test_df": test_df,
        "feature_cols": list(FORECAST_FEATURE_COLS),
        "train_months": sorted(train_months),
        "test_months": sorted(test_months),
    }


def build_anomaly_features(transactions: pd.DataFrame) -> dict[str, Any]:
    """Build transaction-level features for expense anomaly detection."""
    exp = transactions[
        (transactions["type"] == "EXPENSE") & (transactions["status"] == "COMPLETED")
    ].copy()
    exp["created_at"] = pd.to_datetime(exp["created_at"], utc=True)
    exp = exp.sort_values(["user_id", "created_at", "id"]).reset_index(drop=True)

    exp["log_amount"] = np.log1p(exp["amount_vnd"].clip(lower=0.0))
    exp["tx_hour"] = exp["created_at"].dt.hour.astype(float)
    exp["is_late_night"] = exp["created_at"].dt.hour.between(1, 4).astype(float)
    exp["is_weekend"] = (exp["created_at"].dt.dayofweek >= 5).astype(float)
    exp["is_fx"] = (exp["currency"] != "VND").astype(float)

    # Time since previous transaction for the same user (in hours, clipped at 720h)
    prev_ts = exp.groupby("user_id")["created_at"].shift(1)
    hours_diff = (exp["created_at"] - prev_ts).dt.total_seconds() / 3600.0
    median_hours = float(hours_diff.median()) if hours_diff.notna().any() else 24.0
    exp["hours_since_prev_tx"] = hours_diff.fillna(median_hours).clip(lower=0.0, upper=720.0)

    # Robust user-category statistics (median + IQR-scaled std so extreme outliers do not mask themselves)
    uc_stats = exp.groupby(["user_id", "category"])["amount_vnd"].agg(
        uc_median="median",
        uc_q25=lambda s: float(np.percentile(s, 25)),
        uc_q75=lambda s: float(np.percentile(s, 75)),
    ).reset_index()
    uc_stats["uc_robust_std"] = np.maximum(
        (uc_stats["uc_q75"] - uc_stats["uc_q25"]) / 1.349,
        uc_stats["uc_median"] * 0.25,
    ).clip(lower=50_000.0)

    exp = exp.merge(uc_stats[["user_id", "category", "uc_median", "uc_robust_std"]], on=["user_id", "category"], how="left")
    exp["user_cat_zscore"] = ((exp["amount_vnd"] - exp["uc_median"]) / exp["uc_robust_std"]).clip(lower=-5.0, upper=50.0)

    # User-level and category-level ratios
    user_med = exp.groupby("user_id")["amount_vnd"].transform("median").clip(lower=10_000.0)
    cat_med = exp.groupby("category")["amount_vnd"].transform("median").clip(lower=10_000.0)
    exp["ratio_to_user_mean"] = (exp["amount_vnd"] / user_med).clip(upper=100.0)
    exp["ratio_to_cat_mean"] = (exp["amount_vnd"] / cat_med).clip(upper=100.0)

    # Unexpected FX score: high when a typically domestic-only user makes a large FX transaction
    user_fx_rate = exp.groupby("user_id")["is_fx"].transform("mean")
    exp["unexpected_fx_score"] = exp["is_fx"] * (1.0 - user_fx_rate) * np.log1p(exp["ratio_to_cat_mean"])

    # Clean any residual non-finite values
    for col in ANOMALY_FEATURE_COLS:
        exp[col] = pd.to_numeric(exp[col], errors="coerce").replace([np.inf, -np.inf], np.nan).fillna(0.0)

    LOGGER.info(
        "Built anomaly features: %d expense transactions, %d true labeled anomalies (%.2f%%)",
        len(exp),
        int(exp["is_anomaly_true"].sum()),
        100.0 * float(exp["is_anomaly_true"].mean()) if len(exp) else 0.0,
    )

    return {
        "df": exp,
        "feature_cols": list(ANOMALY_FEATURE_COLS),
    }


def build_segmentation_features(
    transactions: pd.DataFrame,
    users: pd.DataFrame,
    budgets: pd.DataFrame,
) -> dict[str, Any]:
    """Build user-level behavioral feature table for customer segmentation."""
    tx = transactions[transactions["status"] == "COMPLETED"].copy()
    tx["created_at"] = pd.to_datetime(tx["created_at"], utc=True)
    tx["month_str"] = tx["created_at"].dt.strftime("%Y-%m")
    tx["is_expense"] = tx["type"] == "EXPENSE"
    tx["is_income"] = tx["type"] == "INCOME"
    tx["is_fx"] = tx["currency"] != "VND"
    tx["is_weekend"] = tx["created_at"].dt.dayofweek >= 5

    tx["exp_vnd"] = np.where(tx["is_expense"], tx["amount_vnd"], 0.0)
    tx["inc_vnd"] = np.where(tx["is_income"], tx["amount_vnd"], 0.0)

    # Monthly averages per user
    user_month = (
        tx.groupby(["user_id", "month_str"], as_index=False)
        .agg(
            month_income=("inc_vnd", "sum"),
            month_expense=("exp_vnd", "sum"),
            month_tx_count=("id", "count"),
        )
    )
    user_agg = (
        user_month.groupby("user_id", as_index=False)
        .agg(
            active_months=("month_str", "nunique"),
            avg_monthly_income=("month_income", "mean"),
            avg_monthly_expense=("month_expense", "mean"),
            tx_frequency_monthly=("month_tx_count", "mean"),
        )
    )
    user_agg["saving_rate"] = np.where(
        user_agg["avg_monthly_income"] > 0,
        (user_agg["avg_monthly_income"] - user_agg["avg_monthly_expense"]) / user_agg["avg_monthly_income"],
        0.0,
    ).clip(-0.5, 0.85)

    # Expense transaction stats
    exp = tx[tx["is_expense"]].copy()
    exp_user = (
        exp.groupby("user_id", as_index=False)
        .agg(
            avg_tx_amount=("amount_vnd", "mean"),
            fx_ratio=("is_fx", "mean"),
            fx_volume_vnd=("amount_vnd", lambda s: float(s[exp.loc[s.index, "is_fx"]].sum())),
            total_exp_vnd=("amount_vnd", "sum"),
            recurring_ratio=("is_recurring", "mean"),
            weekend_spend_ratio=("is_weekend", "mean"),
        )
    )
    exp_user["fx_volume_share"] = np.where(
        exp_user["total_exp_vnd"] > 0, exp_user["fx_volume_vnd"] / exp_user["total_exp_vnd"], 0.0
    )

    # Category diversity (Shannon entropy across all expense categories per user)
    cat_user = exp.groupby(["user_id", "category"], as_index=False)["amount_vnd"].sum()
    div_df = (
        cat_user.groupby("user_id")["amount_vnd"]
        .apply(lambda s: _shannon_entropy(s.to_numpy(dtype=float)))
        .reset_index(name="category_diversity")
    )

    # Budget violation rate per user
    umc = exp.groupby(["user_id", "month_str", "category"], as_index=False)["amount_vnd"].sum()
    umc = umc.merge(budgets[["user_id", "category", "monthly_limit_vnd"]], on=["user_id", "category"], how="left")
    umc["over_budget"] = (umc["amount_vnd"] > umc["monthly_limit_vnd"]).astype(float)
    bdg_user = umc.groupby("user_id", as_index=False)["over_budget"].mean().rename(
        columns={"over_budget": "budget_violation_rate"}
    )

    seg_df = (
        users[["id", "income_monthly"]]
        .rename(columns={"id": "user_id"})
        .merge(user_agg, on="user_id", how="inner")
        .merge(exp_user, on="user_id", how="left")
        .merge(div_df, on="user_id", how="left")
        .merge(bdg_user, on="user_id", how="left")
    )

    for col in SEGMENTATION_FEATURE_COLS:
        seg_df[col] = pd.to_numeric(seg_df[col], errors="coerce").replace([np.inf, -np.inf], np.nan).fillna(0.0)

    LOGGER.info("Built segmentation features for %d users across %d features", len(seg_df), len(SEGMENTATION_FEATURE_COLS))
    return {
        "df": seg_df,
        "feature_cols": list(SEGMENTATION_FEATURE_COLS),
    }
