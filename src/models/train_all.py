"""Train and evaluate all NeoViet360 ML models:
  1. Monthly Spending Forecasting (Baselines vs Ridge, Random Forest, Gradient Boosting)
  2. Expense Anomaly Detection (Rule-Based Baseline vs Isolation Forest)
  3. Customer Segmentation (StandardScaler + K-Means across k=3,4,5)

Saves full metadata, hyperparameters, feature columns, and real measured metrics
to models/model_registry.json.
"""

from __future__ import annotations

import logging
import math
from datetime import datetime, timezone
from typing import Any

import numpy as np
import pandas as pd
from sklearn.cluster import KMeans
from sklearn.ensemble import GradientBoostingRegressor, IsolationForest, RandomForestRegressor
from sklearn.linear_model import Ridge
from sklearn.metrics import (
    f1_score,
    mean_absolute_error,
    precision_score,
    r2_score,
    recall_score,
    roc_auc_score,
    root_mean_squared_error,
    silhouette_score,
)
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from src.config import CATEGORY_METADATA, DATASET_VERSION, DEFAULT_SEED, HOLIDAY_MONTHS

LOGGER = logging.getLogger(__name__)


def _mape(y_true: np.ndarray, y_pred: np.ndarray) -> float:
    denom = np.maximum(np.abs(y_true), 1.0)
    return float(np.mean(np.abs((y_true - y_pred) / denom)) * 100.0)


def _next_months(last_month_str: str, horizon: int = 3) -> list[str]:
    year, month = map(int, last_month_str.split("-"))
    out: list[str] = []
    for _ in range(horizon):
        month += 1
        if month > 12:
            month = 1
            year += 1
        out.append(f"{year:04d}-{month:02d}")
    return out


def train_forecasting(
    forecast_bundle: dict[str, Any],
    monthly_spending: list[dict[str, Any]],
    seed: int = DEFAULT_SEED,
    horizon_months: int = 3,
) -> dict[str, Any]:
    """Train and compare spending forecasting baselines and ML models on temporal split."""
    train_df: pd.DataFrame = forecast_bundle["train_df"]
    test_df: pd.DataFrame = forecast_bundle["test_df"]
    panel: pd.DataFrame = forecast_bundle["panel"]
    feature_cols: list[str] = forecast_bundle["feature_cols"]

    X_train = train_df[feature_cols].to_numpy(dtype=float)
    y_train = train_df["target_expense"].to_numpy(dtype=float)
    X_test = test_df[feature_cols].to_numpy(dtype=float)
    y_test = test_df["target_expense"].to_numpy(dtype=float)

    # Baselines
    naive_pred = test_df["lag_1m_expense"].to_numpy(dtype=float)
    ma3_pred = test_df["rolling_3m_mean_expense"].to_numpy(dtype=float)

    results: list[dict[str, Any]] = []

    def _record(name: str, model_type: str, y_pred: np.ndarray) -> dict[str, Any]:
        mae = float(mean_absolute_error(y_test, y_pred))
        rmse = float(root_mean_squared_error(y_test, y_pred))
        mape = _mape(y_test, y_pred)
        r2 = float(r2_score(y_test, y_pred))
        entry = {
            "model": name,
            "type": model_type,
            "mae_vnd": round(mae, 0),
            "rmse_vnd": round(rmse, 0),
            "mape_pct": round(mape, 2),
            "r2": round(r2, 4),
        }
        results.append(entry)
        return entry

    _record("Last-Month Naive", "baseline", naive_pred)
    _record("3-Month Moving Average", "baseline", ma3_pred)

    models: dict[str, Any] = {
        "Ridge Regression": Pipeline(
            [("scaler", StandardScaler()), ("ridge", Ridge(alpha=15.0, random_state=seed))]
        ),
        "Random Forest": RandomForestRegressor(
            n_estimators=180,
            max_depth=10,
            min_samples_leaf=4,
            random_state=seed,
            n_jobs=-1,
        ),
        "Gradient Boosting": GradientBoostingRegressor(
            n_estimators=180,
            max_depth=4,
            learning_rate=0.05,
            subsample=0.85,
            random_state=seed,
        ),
    }

    fitted_models: dict[str, Any] = {}
    test_preds: dict[str, np.ndarray] = {}

    for name, est in models.items():
        est.fit(X_train, y_train)
        pred = np.clip(est.predict(X_test), a_min=0.0, a_max=None)
        fitted_models[name] = est
        test_preds[name] = pred
        _record(name, "ml", pred)

    # Pick best ML model by lowest MAE
    ml_results = [r for r in results if r["type"] == "ml"]
    best_entry = min(ml_results, key=lambda r: r["mae_vnd"])
    best_name = best_entry["model"]
    best_model = fitted_models[best_name]
    best_pred = test_preds[best_name]

    # Improvement over naive baseline
    naive_mae = results[0]["mae_vnd"]
    mae_improvement_pct = round(100.0 * (naive_mae - best_entry["mae_vnd"]) / max(1.0, naive_mae), 2)

    # Extract feature importance from best model (or Gradient Boosting if linear won, noting method)
    if hasattr(best_model, "feature_importances_"):
        raw_imp = best_model.feature_importances_
    elif isinstance(best_model, Pipeline) and hasattr(best_model.named_steps.get("ridge"), "coef_"):
        raw_imp = np.abs(best_model.named_steps["ridge"].coef_)
    else:
        raw_imp = fitted_models["Gradient Boosting"].feature_importances_

    imp_sum = float(np.sum(raw_imp)) or 1.0
    feature_importance = sorted(
        [
            {"feature": col, "importance_pct": round(100.0 * float(val) / imp_sum, 2)}
            for col, val in zip(feature_cols, raw_imp)
        ],
        key=lambda x: x["importance_pct"],
        reverse=True,
    )[:10]

    # Iterative multi-step platform forecast for next 3 months
    last_month = monthly_spending[-1]["month"]
    future_months = _next_months(last_month, horizon=horizon_months)

    # Active users in the final observed month
    latest_users = panel[panel["month_str"] == last_month]["user_id"].unique().tolist()
    user_state: dict[str, dict[str, Any]] = {}
    recent_panel = panel[panel["user_id"].isin(latest_users)].sort_values(["user_id", "month_str"])
    for uid, grp in recent_panel.groupby("user_id", sort=False):
        tail = grp.tail(3)
        exps = tail["total_expense"].tolist()
        while len(exps) < 3:
            exps.insert(0, exps[0])
        last_row = tail.iloc[-1]
        user_state[uid] = {
            "lags": exps[-3:],  # [t-2, t-1, t]
            "last_income": float(last_row["total_income"]),
            "last_tx_count": float(last_row["tx_count"]),
            "last_wknd_ratio": float(last_row["weekend_spend_ratio"]),
            "last_rec_ratio": float(last_row["recurring_ratio"]),
            "last_entropy": float(last_row["category_entropy"]),
            "user_income_monthly": float(last_row["user_income_monthly"]),
        }

    # Estimate relative uncertainty from test-set monthly aggregate error
    test_eval = test_df[["month_str", "target_expense"]].copy()
    test_eval["pred"] = best_pred
    agg_test = test_eval.groupby("month_str", as_index=False).sum()
    agg_rel_err = float(
        np.mean(np.abs(agg_test["target_expense"] - agg_test["pred"]) / np.maximum(agg_test["target_expense"], 1.0))
    )
    band_half_width = max(0.045, min(0.14, agg_rel_err * 1.65))

    history_and_forecast: list[dict[str, Any]] = [
        {
            "month": m["month"],
            "actual_expense": m["total_expense"],
            "predicted_expense": None,
            "lower_bound": None,
            "upper_bound": None,
            "is_forecast": False,
            "is_holiday_season": m["is_holiday_season"],
        }
        for m in monthly_spending
    ]

    # Attach in-test aggregate predicted values on the last 4 observed months for visual comparison!
    agg_pred_map = dict(zip(agg_test["month_str"], agg_test["pred"]))
    for item in history_and_forecast:
        if item["month"] in agg_pred_map:
            item["predicted_expense"] = round(float(agg_pred_map[item["month"]]), 0)

    per_user_next_month_pred: dict[str, float] = {}
    for step_idx, f_month in enumerate(future_months, start=1):
        m_num = int(f_month.split("-")[1])
        m_sin = math.sin(2.0 * math.pi * m_num / 12.0)
        m_cos = math.cos(2.0 * math.pi * m_num / 12.0)
        is_hol = 1 if m_num in HOLIDAY_MONTHS else 0

        rows_X = []
        uids_order = list(user_state.keys())
        for uid in uids_order:
            st = user_state[uid]
            lag1, lag2, lag3 = st["lags"][-1], st["lags"][-2], st["lags"][-3]
            r_mean = (lag1 + lag2 + lag3) / 3.0
            r_std = float(np.std([lag1, lag2, lag3], ddof=0))
            rows_X.append(
                [
                    lag1,
                    lag2,
                    lag3,
                    r_mean,
                    r_std,
                    st["last_income"],
                    st["last_tx_count"],
                    st["last_wknd_ratio"],
                    st["last_rec_ratio"],
                    st["last_entropy"],
                    m_sin,
                    m_cos,
                    is_hol,
                    st["user_income_monthly"],
                ]
            )

        X_fut = np.asarray(rows_X, dtype=float)
        preds = np.clip(best_model.predict(X_fut), a_min=0.0, a_max=None)

        for uid, p_val in zip(uids_order, preds):
            user_state[uid]["lags"] = [user_state[uid]["lags"][-2], user_state[uid]["lags"][-1], float(p_val)]
            if step_idx == 1:
                per_user_next_month_pred[uid] = float(p_val)

        total_pred = float(np.sum(preds))
        step_band = band_half_width * (1.0 + 0.25 * (step_idx - 1))
        history_and_forecast.append(
            {
                "month": f_month,
                "actual_expense": None,
                "predicted_expense": round(total_pred, 0),
                "lower_bound": round(total_pred * (1.0 - step_band), 0),
                "upper_bound": round(total_pred * (1.0 + step_band), 0),
                "is_forecast": True,
                "is_holiday_season": bool(is_hol),
            }
        )

    LOGGER.info(
        "Forecasting complete — Best model: %s (MAE=%.0f VND, MAPE=%.2f%%, R2=%.4f, %+.1f%% vs Naive)",
        best_name,
        best_entry["mae_vnd"],
        best_entry["mape_pct"],
        best_entry["r2"],
        mae_improvement_pct,
    )

    return {
        "snapshot_section": {
            "horizon_months": horizon_months,
            "best_model": best_name,
            "mae_improvement_vs_naive_pct": mae_improvement_pct,
            "train_period": f"{forecast_bundle['train_months'][0]} to {forecast_bundle['train_months'][-1]}",
            "test_period": f"{forecast_bundle['test_months'][0]} to {forecast_bundle['test_months'][-1]}",
            "train_rows": int(len(train_df)),
            "test_rows": int(len(test_df)),
            "model_comparison": results,
            "feature_importance": feature_importance,
            "history_and_forecast": history_and_forecast,
        },
        "per_user_next_month_pred": per_user_next_month_pred,
        "registry_entry": {
            "model_name": best_name,
            "model_version": "2.0.0",
            "task": "monthly_spending_forecasting",
            "trained_at": datetime.now(timezone.utc).isoformat(),
            "dataset_version": DATASET_VERSION,
            "split_strategy": "strict_temporal_14m_train_4m_test",
            "feature_columns": feature_cols,
            "hyperparameters": {
                "ridge_alpha": 15.0,
                "rf_n_estimators": 180,
                "rf_max_depth": 10,
                "gb_n_estimators": 180,
                "gb_max_depth": 4,
                "gb_learning_rate": 0.05,
                "random_state": seed,
            },
            "metrics": best_entry,
            "all_models_benchmark": results,
            "mae_improvement_vs_naive_pct": mae_improvement_pct,
        },
    }


def _explain_anomaly(row: pd.Series) -> tuple[str, str]:
    reasons_vi: list[str] = []
    reasons_en: list[str] = []

    z = float(row["user_cat_zscore"])
    ratio = float(row["ratio_to_cat_mean"])
    late = bool(row["is_late_night"] >= 0.5)
    is_fx = bool(row["is_fx"] >= 0.5)
    unexp_fx = float(row["unexpected_fx_score"])
    cat_vi = str(CATEGORY_METADATA.get(str(row["category"]), {}).get("label_vi", row["category"]))

    if z >= 4.0:
        reasons_vi.append(f"Số tiền vượt trội (Z-score {z:.1f}σ, gấp {ratio:.1f}x mức trung vị nhóm {cat_vi})")
        reasons_en.append(f"Extreme amount spike (Z-score {z:.1f}σ, {ratio:.1f}x category median)")
    elif z >= 2.5:
        reasons_vi.append(f"Giá trị giao dịch cao bất thường so với lịch sử cá nhân (Z-score {z:.1f}σ)")
        reasons_en.append(f"Unusually high value vs personal history (Z-score {z:.1f}σ)")

    if late:
        hour = int(row["tx_hour"])  # the simulated user's local time
        reasons_vi.append(f"Phát sinh lúc nửa đêm ({hour:02d}:00)")
        reasons_en.append(f"Late-night activity ({hour:02d}:00)")

    if is_fx and (unexp_fx >= 1.0 or float(row["amount_vnd"]) >= 8_000_000):
        reasons_vi.append(f"Giao dịch ngoại tệ giá trị cao ({row['currency']})")
        reasons_en.append(f"High-value cross-border {row['currency']} charge")

    if not reasons_vi:
        reasons_vi.append("Tổ hợp hành vi (giờ giao dịch, tần suất, giá trị) lệch chuẩn đa chiều")
        reasons_en.append("Multi-dimensional behavioral outlier across amount, timing, and cadence")

    return "; ".join(reasons_vi), "; ".join(reasons_en)


def train_anomaly_detection(
    anomaly_bundle: dict[str, Any],
    seed: int = DEFAULT_SEED,
) -> dict[str, Any]:
    """Benchmark Rule-Based Baseline vs Isolation Forest on labeled expense anomalies."""
    df: pd.DataFrame = anomaly_bundle["df"].copy()
    feature_cols: list[str] = anomaly_bundle["feature_cols"]

    y_true = df["is_anomaly_true"].astype(int).to_numpy()
    X = df[feature_cols].to_numpy(dtype=float)

    # 1. Rule-Based Baseline (Z-score > 3.0 or late-night high value)
    rule_score = (
        df["user_cat_zscore"].clip(lower=0.0).to_numpy()
        + 3.0 * (df["is_late_night"].to_numpy() * (df["ratio_to_cat_mean"].to_numpy() > 2.0))
    )
    rule_pred = (
        (df["user_cat_zscore"].to_numpy() > 3.0)
        | ((df["is_late_night"].to_numpy() >= 0.5) & (df["ratio_to_cat_mean"].to_numpy() > 2.5))
    ).astype(int)

    # 2. Isolation Forest ML model
    # Use core risk-focused scaled features so Isolation Forest focuses sharply on spending, timing, and FX anomalies
    iso_pipe = Pipeline(
        [
            ("scaler", StandardScaler()),
            (
                "iso_forest",
                IsolationForest(
                    n_estimators=220,
                    contamination=0.015,
                    max_samples=1024,
                    random_state=seed,
                    n_jobs=-1,
                ),
            ),
        ]
    )
    iso_pipe.fit(X)
    raw_decision = iso_pipe.decision_function(X)  # higher = more normal
    iso_score = -raw_decision  # higher = more anomalous
    iso_pred = (iso_pipe.predict(X) == -1).astype(int)

    def _eval_detector(name: str, model_type: str, preds: np.ndarray, scores: np.ndarray) -> dict[str, Any]:
        prec = float(precision_score(y_true, preds, zero_division=0))
        rec = float(recall_score(y_true, preds, zero_division=0))
        f1 = float(f1_score(y_true, preds, zero_division=0))
        top50_idx = np.argsort(scores)[::-1][:50]
        p_at_50 = float(np.mean(y_true[top50_idx])) if len(top50_idx) > 0 else 0.0
        auc = float(roc_auc_score(y_true, scores)) if len(np.unique(y_true)) > 1 else 0.0
        return {
            "model": name,
            "type": model_type,
            "flagged_count": int(preds.sum()),
            "precision": round(prec, 4),
            "recall": round(rec, 4),
            "f1": round(f1, 4),
            "precision_at_50": round(p_at_50, 4),
            "roc_auc": round(auc, 4),
        }

    rule_metrics = _eval_detector("Rule-Based (Z>3 / Late-Night)", "baseline", rule_pred, rule_score)
    iso_metrics = _eval_detector("Isolation Forest", "ml", iso_pred, iso_score)

    # Scale Isolation Forest score to 0-100 risk score for UI display
    p5, p999 = float(np.percentile(iso_score, 5)), float(np.percentile(iso_score, 99.9))
    risk_score_100 = np.clip(100.0 * (iso_score - p5) / max(1e-6, p999 - p5), 0.0, 100.0)

    df["iso_pred"] = iso_pred
    df["risk_score"] = risk_score_100
    flagged_df = df[df["iso_pred"] == 1].sort_values("risk_score", ascending=False)
    high_risk_count = int((flagged_df["risk_score"] >= 80.0).sum())

    top_alerts: list[dict[str, Any]] = []
    for _, row in flagged_df.head(25).iterrows():
        reason_vi, reason_en = _explain_anomaly(row)
        cat_meta = CATEGORY_METADATA.get(str(row["category"]), {"label_vi": str(row["category"])})
        r_score = round(float(row["risk_score"]), 1)
        top_alerts.append(
            {
                "transaction_id": str(row["id"]),
                "user_id": str(row["user_id"]),
                "timestamp": pd.Timestamp(row["created_at"]).isoformat(),
                "category": str(row["category"]),
                "category_label_vi": str(cat_meta["label_vi"]),
                "currency": str(row["currency"]),
                "amount_original": round(float(row["amount"]), 2),
                "amount_vnd": round(float(row["amount_vnd"]), 0),
                "risk_score": r_score,
                "severity": "HIGH" if r_score >= 82.0 else "MEDIUM",
                "zscore": round(float(row["user_cat_zscore"]), 2),
                "reason_vi": reason_vi,
                "reason_en": reason_en,
            }
        )

    LOGGER.info(
        "Anomaly Detection complete — Isolation Forest: P=%.3f, R=%.3f, F1=%.3f, P@50=%.3f, AUC=%.4f (Baseline F1=%.3f)",
        iso_metrics["precision"],
        iso_metrics["recall"],
        iso_metrics["f1"],
        iso_metrics["precision_at_50"],
        iso_metrics["roc_auc"],
        rule_metrics["f1"],
    )

    return {
        "snapshot_section": {
            "summary": {
                "total_evaluated_expense_tx": int(len(df)),
                "true_anomalies_in_dataset": int(y_true.sum()),
                "total_flagged": int(iso_pred.sum()),
                "high_risk_count": high_risk_count,
                "anomaly_rate_pct": round(100.0 * int(iso_pred.sum()) / max(1, len(df)), 2),
                "precision": iso_metrics["precision"],
                "recall": iso_metrics["recall"],
                "f1": iso_metrics["f1"],
                "precision_at_50": iso_metrics["precision_at_50"],
                "roc_auc": iso_metrics["roc_auc"],
            },
            "model_comparison": [rule_metrics, iso_metrics],
            "top_alerts": top_alerts,
        },
        "registry_entry": {
            "model_name": "Isolation Forest",
            "model_version": "2.0.0",
            "task": "expense_anomaly_detection",
            "trained_at": datetime.now(timezone.utc).isoformat(),
            "dataset_version": DATASET_VERSION,
            "feature_columns": feature_cols,
            "hyperparameters": {
                "n_estimators": 220,
                "contamination": 0.015,
                "max_samples": 1024,
                "random_state": seed,
            },
            "metrics": iso_metrics,
            "baseline_metrics": rule_metrics,
        },
    }


def train_segmentation(
    seg_bundle: dict[str, Any],
    per_user_next_month_pred: dict[str, float] | None = None,
    seed: int = DEFAULT_SEED,
) -> dict[str, Any]:
    """Run StandardScaler + K-Means across k=3,4,5 and assign business personas for k=4."""
    df: pd.DataFrame = seg_bundle["df"].copy()
    feature_cols: list[str] = seg_bundle["feature_cols"]

    scaler = StandardScaler()
    X_scaled = scaler.fit_transform(df[feature_cols].to_numpy(dtype=float))

    k_evaluation: list[dict[str, Any]] = []
    fitted_by_k: dict[int, tuple[KMeans, np.ndarray, float]] = {}

    for k in (3, 4, 5):
        km = KMeans(n_clusters=k, random_state=seed, n_init=20)
        labels = km.fit_predict(X_scaled)
        sil = float(silhouette_score(X_scaled, labels))
        k_evaluation.append({"k": k, "silhouette_score": round(sil, 4)})
        fitted_by_k[k] = (km, labels, sil)

    selected_k = 4
    km_model, labels, sil_score = fitted_by_k[selected_k]
    df["cluster_id"] = labels

    # Summarize raw clusters to dynamically map centroids to business personas
    raw_stats = (
        df.groupby("cluster_id", as_index=False)
        .agg(
            user_count=("user_id", "count"),
            avg_income_vnd=("avg_monthly_income", "mean"),
            avg_expense_vnd=("avg_monthly_expense", "mean"),
            avg_saving_rate=("saving_rate", "mean"),
            budget_violation_rate=("budget_violation_rate", "mean"),
            fx_ratio=("fx_ratio", "mean"),
            fx_volume_share=("fx_volume_share", "mean"),
            avg_tx_frequency=("tx_frequency_monthly", "mean"),
            avg_category_diversity=("category_diversity", "mean"),
        )
    )

    remaining_ids = set(raw_stats["cluster_id"].tolist())
    persona_map: dict[int, str] = {}

    # 1. Highest FX ratio -> GLOBAL_PROFESSIONAL
    fx_cid = int(raw_stats.loc[raw_stats["fx_ratio"].idxmax(), "cluster_id"])
    persona_map[fx_cid] = "GLOBAL_PROFESSIONAL"
    remaining_ids.discard(fx_cid)

    # 2. Highest budget violation / lowest saving rate among remaining -> BUDGET_STRAINED
    rem_df = raw_stats[raw_stats["cluster_id"].isin(remaining_ids)]
    strained_cid = int(rem_df.loc[rem_df["avg_saving_rate"].idxmin(), "cluster_id"])
    persona_map[strained_cid] = "BUDGET_STRAINED"
    remaining_ids.discard(strained_cid)

    # 3. Highest saving rate among remaining -> DISCIPLINED_SAVER
    rem_df = raw_stats[raw_stats["cluster_id"].isin(remaining_ids)]
    saver_cid = int(rem_df.loc[rem_df["avg_saving_rate"].idxmax(), "cluster_id"])
    persona_map[saver_cid] = "DISCIPLINED_SAVER"
    remaining_ids.discard(saver_cid)

    # 4. Remaining -> LIFESTYLE_SPENDER
    for cid in remaining_ids:
        persona_map[int(cid)] = "LIFESTYLE_SPENDER"

    persona_catalog: dict[str, dict[str, str]] = {
        "DISCIPLINED_SAVER": {
            "name_vi": "Người tiết kiệm kỷ luật",
            "name_en": "Disciplined Savers",
            "badge_color": "#10b981",
            "description_vi": "Thu nhập ổn định, duy trì tỷ lệ tiết kiệm cao và hiếm khi vượt ngân sách tháng.",
            "recommendation_vi": "Đề xuất gói Tiết kiệm Tự động lãi suất bậc thang, Chứng chỉ quỹ ETF và tính năng Auto-Invest định kỳ.",
            "recommendation_en": "Cross-sell tiered automated savings, low-cost ETF portfolios, and recurring wealth-building rules.",
        },
        "GLOBAL_PROFESSIONAL": {
            "name_vi": "Khách hàng toàn cầu đa tiền tệ",
            "name_en": "Global Multi-Currency Professionals",
            "badge_color": "#6366f1",
            "description_vi": "Thu nhập cao nhất hệ thống, giao dịch ngoại tệ USD/EUR/SGD/JPY thường xuyên trên mạng lưới 3 ngân hàng.",
            "recommendation_vi": "Mở rộng thẻ Multi-Currency 0% phí chuyển đổi FX, tỷ giá ưu đãi NeoViet Premier và bảo hiểm du lịch toàn cầu.",
            "recommendation_en": "Offer zero-markup Multi-Currency FX cards, preferential FX lock-in rates, and Premier cross-border perks.",
        },
        "LIFESTYLE_SPENDER": {
            "name_vi": "Chi tiêu phong cách sống",
            "name_en": "Lifestyle Spenders",
            "badge_color": "#f59e0b",
            "description_vi": "Chi mạnh cho Ăn uống, Mua sắm, Giải trí — đặc biệt tăng đột biến vào cuối tuần và mùa lễ hội.",
            "recommendation_vi": "Kích hoạt cảnh báo ngân sách thông minh cuối tuần, thẻ hoàn tiền Dining/Shopping và mục tiêu tiết kiệm gamified.",
            "recommendation_en": "Trigger smart weekend budget nudges, cashback dining/retail cards, and round-up savings goals.",
        },
        "BUDGET_STRAINED": {
            "name_vi": "Rủi ro vượt ngân sách",
            "name_en": "Budget-Strained",
            "badge_color": "#ef4444",
            "description_vi": "Chi tiêu sát hoặc vượt thu nhập hàng tháng, tỷ lệ vi phạm ngân sách cao, cần hỗ trợ kiểm soát dòng tiền.",
            "recommendation_vi": "Cung cấp cố vấn dòng tiền AI, giới hạn chi tiêu mềm theo danh mục thiết yếu và quỹ dự phòng khẩn cấp vi mô.",
            "recommendation_en": "Provide AI cashflow coaching, soft category spending caps, and micro-emergency fund builders.",
        },
    }

    total_users = len(df)
    segments: list[dict[str, Any]] = []
    for row in raw_stats.itertuples(index=False):
        cid = int(row.cluster_id)
        p_code = persona_map[cid]
        info = persona_catalog[p_code]
        cluster_uids = df[df["cluster_id"] == cid]["user_id"].tolist()
        if per_user_next_month_pred:
            preds = [per_user_next_month_pred[u] for u in cluster_uids if u in per_user_next_month_pred]
            next_m_forecast_avg = round(float(np.mean(preds)), 0) if preds else round(float(row.avg_expense_vnd), 0)
        else:
            next_m_forecast_avg = round(float(row.avg_expense_vnd), 0)

        segments.append(
            {
                "cluster_id": cid,
                "persona_code": p_code,
                "name_vi": info["name_vi"],
                "name_en": info["name_en"],
                "badge_color": info["badge_color"],
                "user_count": int(row.user_count),
                "share_pct": round(100.0 * int(row.user_count) / max(1, total_users), 1),
                "avg_income_vnd": round(float(row.avg_income_vnd), 0),
                "avg_expense_vnd": round(float(row.avg_expense_vnd), 0),
                "next_month_forecast_avg_vnd": next_m_forecast_avg,
                "avg_saving_rate_pct": round(100.0 * float(row.avg_saving_rate), 1),
                "budget_violation_rate_pct": round(100.0 * float(row.budget_violation_rate), 1),
                "fx_share_pct": round(100.0 * float(row.fx_ratio), 1),
                "fx_volume_share_pct": round(100.0 * float(row.fx_volume_share), 1),
                "avg_tx_frequency": round(float(row.avg_tx_frequency), 1),
                "description_vi": info["description_vi"],
                "recommendation_vi": info["recommendation_vi"],
                "recommendation_en": info["recommendation_en"],
            }
        )

    # Order segments cleanly by avg_income_vnd descending
    segments.sort(key=lambda s: s["avg_income_vnd"], reverse=True)

    LOGGER.info(
        "Segmentation complete — K-Means (k=%d, silhouette=%.4f; eval=%s)",
        selected_k,
        sil_score,
        k_evaluation,
    )

    return {
        "snapshot_section": {
            "algorithm": "K-Means (StandardScaler)",
            "k": selected_k,
            "silhouette_score": round(sil_score, 4),
            "k_evaluation": k_evaluation,
            "segments": segments,
        },
        "user_clusters": df[["user_id", "cluster_id"]].assign(
            persona_code=lambda d: d["cluster_id"].map(persona_map)
        ),
        "registry_entry": {
            "model_name": "K-Means Clustering",
            "model_version": "2.0.0",
            "task": "customer_segmentation",
            "trained_at": datetime.now(timezone.utc).isoformat(),
            "dataset_version": DATASET_VERSION,
            "feature_columns": feature_cols,
            "hyperparameters": {
                "n_clusters": selected_k,
                "n_init": 20,
                "scaler": "StandardScaler",
                "random_state": seed,
            },
            "metrics": {
                "silhouette_score": round(sil_score, 4),
                "inertia": round(float(km_model.inertia_), 2),
                "k_evaluation": k_evaluation,
            },
        },
    }


def train_all_models(
    forecast_bundle: dict[str, Any],
    anomaly_bundle: dict[str, Any],
    seg_bundle: dict[str, Any],
    monthly_spending: list[dict[str, Any]],
    seed: int = DEFAULT_SEED,
) -> dict[str, Any]:
    """Run all three ML tasks and assemble unified snapshot + model registry payloads."""
    forecast_out = train_forecasting(forecast_bundle, monthly_spending, seed=seed)
    anomaly_out = train_anomaly_detection(anomaly_bundle, seed=seed)
    seg_out = train_segmentation(
        seg_bundle,
        per_user_next_month_pred=forecast_out["per_user_next_month_pred"],
        seed=seed,
    )

    model_registry = {
        "registry_version": "2.0.0",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "dataset_version": DATASET_VERSION,
        "seed": seed,
        "models": {
            "spending_forecasting": forecast_out["registry_entry"],
            "anomaly_detection": anomaly_out["registry_entry"],
            "customer_segmentation": seg_out["registry_entry"],
        },
    }

    return {
        "forecast": forecast_out["snapshot_section"],
        "anomalies": anomaly_out["snapshot_section"],
        "user_segments": seg_out["snapshot_section"],
        "model_registry": model_registry,
    }
