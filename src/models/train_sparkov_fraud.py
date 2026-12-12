"""Train and honestly evaluate an independent card-fraud model on Sparkov (CC0-1.0).

Evaluation design (zero circularity, zero look-ahead):
  1. Primary split: strict temporal train -> val -> test (`split` column in sparkov.parquet).
  2. Secondary check: account-disjoint cross-validation (`acct_fold` column, 10 disjoint folds).
  3. Baselines first:
       - Amount Z-Score Rule (strictly past-only per-account z-score)
       - Isolation Forest (existing train_all.py setup, fitted strictly on train)
  4. Primary ML model: sklearn HistGradientBoostingClassifier (already in requirements-data.txt),
     selected on VAL PR-AUC and evaluated once on the held-out TEST period only.
  5. Exports compact serving artifact (<= 2 MB) to models/sparkov_fraud_hgb.joblib
     and updates models/model_registry.json under models.card_fraud_sparkov.

Example:
  python -m src.models.train_sparkov_fraud
"""

from __future__ import annotations

import argparse
import json
import logging
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier, IsolationForest
from sklearn.metrics import average_precision_score, roc_auc_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from src.config import DEFAULT_SEED, MODEL_REGISTRY_PATH, MODELS_DIR, PROJECT_ROOT
from src.features.fraud_features import (
    SPARKOV_FEATURE_COLS,
    SparkovCategoryChannelEncoder,
    build_sparkov_causal_features,
)

LOGGER = logging.getLogger(__name__)

SPARKOV_PARQUET_PATH = PROJECT_ROOT / "data" / "external" / "sparkov" / "sparkov.parquet"
SPARKOV_MANIFEST_PATH = PROJECT_ROOT / "data" / "external" / "sparkov_manifest.json"
SPARKOV_ARTIFACT_PATH = MODELS_DIR / "sparkov_fraud_hgb.joblib"
MAX_ARTIFACT_BYTES = 2 * 1024 * 1024  # 2 MB limit
DEFAULT_DAILY_ALERT_BUDGET = 25
MODEL_VERSION = "1.0.0"


def evaluate_fraud_scores(
    y_true: np.ndarray,
    scores: np.ndarray,
    timestamps: pd.Series | np.ndarray,
    daily_alert_budget: int = DEFAULT_DAILY_ALERT_BUDGET,
    top_k: int = 100,
) -> dict[str, Any]:
    """Compute ranking and fixed-daily-alert-budget metrics on a held-out split."""
    y = np.asarray(y_true, dtype=np.int8)
    s = np.asarray(scores, dtype=np.float64)
    n = len(y)
    positives = int(y.sum())

    if n == 0 or positives == 0 or positives == n:
        raise ValueError(f"Invalid label distribution for evaluation: n={n}, positives={positives}")

    pr_auc = float(average_precision_score(y, s))
    roc_auc = float(roc_auc_score(y, s))

    # Precision@K (top_k overall highest-scored transactions)
    k = min(int(top_k), n)
    order_desc = np.argsort(-s, kind="mergesort")
    top_k_idx = order_desc[:k]
    p_at_k = float(np.mean(y[top_k_idx])) if k > 0 else 0.0

    # Fixed daily alert budget: top `daily_alert_budget` highest-scored rows per calendar day
    day_keys = pd.DatetimeIndex(pd.to_datetime(timestamps, utc=True)).strftime("%Y-%m-%d").to_numpy()
    day_codes, unique_days = pd.factorize(day_keys, sort=True)
    n_days = len(unique_days)

    flagged = np.zeros(n, dtype=bool)
    # Sort once by (day_code, -score) so top-B per day is a single linear pass
    sort_idx = np.lexsort((-s, day_codes))
    sorted_days = day_codes[sort_idx]
    day_starts = np.concatenate(([0], np.flatnonzero(sorted_days[1:] != sorted_days[:-1]) + 1, [n]))
    for i in range(len(day_starts) - 1):
        ds = int(day_starts[i])
        de = int(day_starts[i + 1])
        take = min(int(daily_alert_budget), de - ds)
        flagged[sort_idx[ds : ds + take]] = True

    flagged_count = int(flagged.sum())
    tp_budget = int(y[flagged].sum())
    prec_budget = float(tp_budget / flagged_count) if flagged_count > 0 else 0.0
    rec_budget = float(tp_budget / positives) if positives > 0 else 0.0

    return {
        "pr_auc": round(pr_auc, 4),
        "roc_auc": round(roc_auc, 4),
        "precision_at_k": round(p_at_k, 4),
        "precision_at_100": round(p_at_k, 4),
        "daily_alert_budget": int(daily_alert_budget),
        "days_evaluated": int(n_days),
        "flagged_at_daily_budget": flagged_count,
        "true_positives_at_daily_budget": tp_budget,
        "precision_at_daily_budget": round(prec_budget, 4),
        "recall_at_daily_budget": round(rec_budget, 4),
    }


def calibrate_threshold_for_daily_budget(
    scores: np.ndarray,
    timestamps: pd.Series | np.ndarray,
    daily_alert_budget: int = DEFAULT_DAILY_ALERT_BUDGET,
) -> float:
    """Choose a fixed score threshold on VAL yielding ~daily_alert_budget alerts/day."""
    s = np.asarray(scores, dtype=np.float64)
    n_days = int(pd.DatetimeIndex(pd.to_datetime(timestamps, utc=True)).strftime("%Y-%m-%d").nunique())
    target_alerts = min(len(s), max(1, n_days * int(daily_alert_budget)))
    kth = max(0, len(s) - target_alerts)
    return float(np.partition(s, kth)[kth])


def evaluate_fixed_threshold(
    y_true: np.ndarray,
    scores: np.ndarray,
    timestamps: pd.Series | np.ndarray,
    threshold: float,
) -> dict[str, Any]:
    """Apply a VAL-calibrated fixed threshold unchanged to TEST."""
    y = np.asarray(y_true, dtype=np.int8)
    s = np.asarray(scores, dtype=np.float64)
    n_days = max(1, int(pd.DatetimeIndex(pd.to_datetime(timestamps, utc=True)).strftime("%Y-%m-%d").nunique()))
    preds = s >= float(threshold)
    flagged = int(preds.sum())
    tp = int(y[preds].sum())
    positives = int(y.sum())
    return {
        "threshold": round(float(threshold), 6),
        "flagged_total": flagged,
        "avg_alerts_per_day": round(flagged / n_days, 2),
        "precision": round(tp / flagged, 4) if flagged > 0 else 0.0,
        "recall": round(tp / positives, 4) if positives > 0 else 0.0,
    }


def score_transactions_with_bundle(df: pd.DataFrame, bundle: dict[str, Any]) -> np.ndarray:
    """Compute fraud probabilities for a transaction DataFrame using an exported bundle."""
    causal = build_sparkov_causal_features(df)
    encoded = bundle["encoder"].transform(causal)
    X = encoded[bundle["feature_columns"]].to_numpy(dtype=np.float32)
    return bundle["model"].predict_proba(X)[:, 1]


def _make_hgb(params: dict[str, Any], seed: int) -> HistGradientBoostingClassifier:
    return HistGradientBoostingClassifier(
        max_iter=int(params["max_iter"]),
        learning_rate=float(params["learning_rate"]),
        max_leaf_nodes=int(params["max_leaf_nodes"]),
        min_samples_leaf=int(params["min_samples_leaf"]),
        l2_regularization=float(params["l2_regularization"]),
        early_stopping=True,
        validation_fraction=0.1,
        n_iter_no_change=15,
        random_state=seed,
    )


def _run_account_disjoint_cv(
    causal_df: pd.DataFrame,
    best_params: dict[str, Any],
    daily_alert_budget: int,
    seed: int,
) -> dict[str, Any]:
    """Secondary check: evaluate strictly across the dataset's account-disjoint `acct_fold`s.

    In each fold, held-out accounts NEVER appear in training or category/channel encoding.
    """
    folds = sorted(int(f) for f in causal_df["acct_fold"].unique())
    oof_hgb = np.zeros(len(causal_df), dtype=np.float64)
    oof_z = causal_df["acct_amt_zscore_prev"].to_numpy(dtype=np.float64)
    fold_metrics: list[dict[str, Any]] = []

    for fold_id in folds:
        val_mask = (causal_df["acct_fold"] == fold_id).to_numpy()
        tr_mask = ~val_mask

        tr_df = causal_df.loc[tr_mask]
        va_df = causal_df.loc[val_mask]

        # Enforce zero account overlap
        tr_accts = set(tr_df["account"].unique())
        va_accts = set(va_df["account"].unique())
        assert tr_accts.isdisjoint(va_accts), f"Account leakage detected in acct_fold={fold_id}"

        enc = SparkovCategoryChannelEncoder(smoothing_m=100.0).fit(tr_df, label_col="label")
        tr_enc = enc.transform(tr_df)
        va_enc = enc.transform(va_df)

        X_tr = tr_enc[SPARKOV_FEATURE_COLS].to_numpy(dtype=np.float32)
        y_tr = tr_df["label"].to_numpy(dtype=np.int8)
        X_va = va_enc[SPARKOV_FEATURE_COLS].to_numpy(dtype=np.float32)
        y_va = va_df["label"].to_numpy(dtype=np.int8)

        clf = _make_hgb(best_params, seed=seed + fold_id)
        clf.fit(X_tr, y_tr)
        va_scores = clf.predict_proba(X_va)[:, 1]
        oof_hgb[val_mask] = va_scores

        fm = evaluate_fraud_scores(
            y_va,
            va_scores,
            va_df["ts"],
            daily_alert_budget=daily_alert_budget,
            top_k=100,
        )
        fold_metrics.append(
            {
                "fold": fold_id,
                "rows": int(len(va_df)),
                "accounts": int(len(va_accts)),
                "frauds": int(y_va.sum()),
                "pr_auc": fm["pr_auc"],
                "roc_auc": fm["roc_auc"],
                "precision_at_100": fm["precision_at_100"],
            }
        )
        LOGGER.info(
            "  acct_fold=%d (%d accts, %d rows, %d frauds): PR-AUC=%.4f, ROC-AUC=%.4f, P@100=%.4f",
            fold_id,
            len(va_accts),
            len(va_df),
            int(y_va.sum()),
            fm["pr_auc"],
            fm["roc_auc"],
            fm["precision_at_100"],
        )

    pooled_hgb = evaluate_fraud_scores(
        causal_df["label"].to_numpy(dtype=np.int8),
        oof_hgb,
        causal_df["ts"],
        daily_alert_budget=daily_alert_budget,
        top_k=100,
    )
    pooled_z = evaluate_fraud_scores(
        causal_df["label"].to_numpy(dtype=np.int8),
        oof_z,
        causal_df["ts"],
        daily_alert_budget=daily_alert_budget,
        top_k=100,
    )

    pr_aucs = [m["pr_auc"] for m in fold_metrics]
    roc_aucs = [m["roc_auc"] for m in fold_metrics]
    p100s = [m["precision_at_100"] for m in fold_metrics]

    return {
        "n_folds": len(folds),
        "split_column": "acct_fold",
        "zero_account_overlap_verified": True,
        "mean_pr_auc": round(float(np.mean(pr_aucs)), 4),
        "std_pr_auc": round(float(np.std(pr_aucs, ddof=1)), 4) if len(pr_aucs) > 1 else 0.0,
        "mean_roc_auc": round(float(np.mean(roc_aucs)), 4),
        "std_roc_auc": round(float(np.std(roc_aucs, ddof=1)), 4) if len(roc_aucs) > 1 else 0.0,
        "mean_precision_at_100": round(float(np.mean(p100s)), 4),
        "pooled_oof_metrics": pooled_hgb,
        "pooled_oof_zscore_baseline": {
            "pr_auc": pooled_z["pr_auc"],
            "roc_auc": pooled_z["roc_auc"],
            "precision_at_100": pooled_z["precision_at_100"],
        },
        "folds": fold_metrics,
    }


def _update_model_registry(registry_path: Path, entry: dict[str, Any]) -> None:
    if registry_path.is_file():
        registry = json.loads(registry_path.read_text(encoding="utf-8"))
    else:
        registry = {"registry_version": "2.0.0", "models": {}}

    registry.setdefault("models", {})["card_fraud_sparkov"] = entry
    registry["generated_at"] = datetime.now(timezone.utc).isoformat()
    registry_path.parent.mkdir(parents=True, exist_ok=True)
    registry_path.write_text(json.dumps(registry, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def train_and_evaluate_sparkov(
    parquet_path: Path = SPARKOV_PARQUET_PATH,
    manifest_path: Path = SPARKOV_MANIFEST_PATH,
    artifact_path: Path = SPARKOV_ARTIFACT_PATH,
    registry_path: Path = MODEL_REGISTRY_PATH,
    daily_alert_budget: int = DEFAULT_DAILY_ALERT_BUDGET,
    seed: int = DEFAULT_SEED,
) -> dict[str, Any]:
    """Run full leak-free Sparkov training, baseline comparison, CV check, and export."""
    t0 = time.perf_counter()
    if not parquet_path.is_file():
        raise FileNotFoundError(f"Sparkov parquet not found at {parquet_path}. Run `python -m src.pipeline.fetch_sparkov` first.")

    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.is_file() else {}
    LOGGER.info("Loading Sparkov parquet from %s...", parquet_path)
    raw_df = pd.read_parquet(
        parquet_path,
        columns=["txn_id", "ts", "account", "amount", "category", "channel", "label", "split", "acct_fold"],
    )
    raw_df["ts"] = pd.to_datetime(raw_df["ts"], utc=True)

    # 1. Compute strictly past-only per-account causal features
    LOGGER.info("Building strictly past-only per-account causal features on %d rows...", len(raw_df))
    causal_df = build_sparkov_causal_features(raw_df)

    # 2. Strict temporal split verification
    train_df = causal_df[causal_df["split"] == "train"].copy()
    val_df = causal_df[causal_df["split"] == "val"].copy()
    test_df = causal_df[causal_df["split"] == "test"].copy()

    assert len(train_df) > 0 and len(val_df) > 0 and len(test_df) > 0, "Empty split detected"
    assert train_df["ts"].max() < val_df["ts"].min(), "Temporal leakage: train max >= val min"
    assert val_df["ts"].max() < test_df["ts"].min(), "Temporal leakage: val max >= test min"

    # 3. Fit category/channel encoder STRICTLY on TRAIN split only
    encoder = SparkovCategoryChannelEncoder(smoothing_m=100.0).fit(train_df, label_col="label")
    train_enc = encoder.transform(train_df)
    val_enc = encoder.transform(val_df)
    test_enc = encoder.transform(test_df)

    X_train = train_enc[SPARKOV_FEATURE_COLS].to_numpy(dtype=np.float32)
    y_train = train_df["label"].to_numpy(dtype=np.int8)
    X_val = val_enc[SPARKOV_FEATURE_COLS].to_numpy(dtype=np.float32)
    y_val = val_df["label"].to_numpy(dtype=np.int8)
    X_test = test_enc[SPARKOV_FEATURE_COLS].to_numpy(dtype=np.float32)
    y_test = test_df["label"].to_numpy(dtype=np.int8)

    LOGGER.info(
        "Splits ready | train=%d (%d fraud) | val=%d (%d fraud) | test=%d (%d fraud)",
        len(train_df), int(y_train.sum()), len(val_df), int(y_val.sum()), len(test_df), int(y_test.sum()),
    )

    # 4. Baseline 1: Amount Z-Score Rule (strictly past-only per-account z-score)
    LOGGER.info("Evaluating Baseline 1: Amount Z-Score Rule on TEST...")
    z_val_scores = val_enc["acct_amt_zscore_prev"].to_numpy(dtype=np.float64)
    z_test_scores = test_enc["acct_amt_zscore_prev"].to_numpy(dtype=np.float64)
    z_test_metrics = evaluate_fraud_scores(y_test, z_test_scores, test_df["ts"], daily_alert_budget=daily_alert_budget, top_k=100)
    z_thresh = calibrate_threshold_for_daily_budget(z_val_scores, val_df["ts"], daily_alert_budget=daily_alert_budget)
    z_test_metrics["val_calibrated_threshold_eval"] = evaluate_fixed_threshold(y_test, z_test_scores, test_df["ts"], z_thresh)
    LOGGER.info(
        "Baseline 1 (Z-Score) TEST: PR-AUC=%.4f, ROC-AUC=%.4f, P@100=%.4f, P@%d/d=%.4f, R@%d/d=%.4f",
        z_test_metrics["pr_auc"], z_test_metrics["roc_auc"], z_test_metrics["precision_at_100"],
        daily_alert_budget, z_test_metrics["precision_at_daily_budget"],
        daily_alert_budget, z_test_metrics["recall_at_daily_budget"],
    )

    # 5. Baseline 2: Existing IsolationForest approach (fitted STRICTLY on TRAIN)
    LOGGER.info("Fitting Baseline 2: IsolationForest (n=220, contam=0.015, max_samples=1024) on TRAIN...")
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
    iso_pipe.fit(X_train)
    iso_val_scores = -iso_pipe.decision_function(X_val)
    iso_test_scores = -iso_pipe.decision_function(X_test)
    iso_test_metrics = evaluate_fraud_scores(y_test, iso_test_scores, test_df["ts"], daily_alert_budget=daily_alert_budget, top_k=100)
    iso_thresh = calibrate_threshold_for_daily_budget(iso_val_scores, val_df["ts"], daily_alert_budget=daily_alert_budget)
    iso_test_metrics["val_calibrated_threshold_eval"] = evaluate_fixed_threshold(y_test, iso_test_scores, test_df["ts"], iso_thresh)
    LOGGER.info(
        "Baseline 2 (IsolationForest) TEST: PR-AUC=%.4f, ROC-AUC=%.4f, P@100=%.4f, P@%d/d=%.4f, R@%d/d=%.4f",
        iso_test_metrics["pr_auc"], iso_test_metrics["roc_auc"], iso_test_metrics["precision_at_100"],
        daily_alert_budget, iso_test_metrics["precision_at_daily_budget"],
        daily_alert_budget, iso_test_metrics["recall_at_daily_budget"],
    )

    # 6. Primary ML Model: HistGradientBoostingClassifier (select hyperparameters strictly on VAL)
    candidate_grid: list[dict[str, Any]] = [
        {"max_iter": 200, "learning_rate": 0.05, "max_leaf_nodes": 31, "min_samples_leaf": 50, "l2_regularization": 1.0},
        {"max_iter": 250, "learning_rate": 0.05, "max_leaf_nodes": 63, "min_samples_leaf": 50, "l2_regularization": 1.0},
        {"max_iter": 200, "learning_rate": 0.08, "max_leaf_nodes": 31, "min_samples_leaf": 100, "l2_regularization": 2.0},
    ]
    best_clf: HistGradientBoostingClassifier | None = None
    best_params: dict[str, Any] = {}
    best_val_pr_auc = -1.0
    best_val_scores: np.ndarray | None = None
    val_trials: list[dict[str, Any]] = []

    for idx, params in enumerate(candidate_grid):
        clf = _make_hgb(params, seed=seed)
        clf.fit(X_train, y_train)
        v_scores = clf.predict_proba(X_val)[:, 1]
        v_pr = float(average_precision_score(y_val, v_scores))
        v_roc = float(roc_auc_score(y_val, v_scores))
        val_trials.append(
            {
                "trial": idx,
                "hyperparameters": params,
                "n_iter_": int(clf.n_iter_),
                "val_pr_auc": round(v_pr, 4),
                "val_roc_auc": round(v_roc, 4),
            }
        )
        LOGGER.info("HGB trial %d (n_iter=%d, leaves=%d): VAL PR-AUC=%.4f, VAL ROC-AUC=%.4f", idx, clf.n_iter_, params["max_leaf_nodes"], v_pr, v_roc)
        if v_pr > best_val_pr_auc:
            best_val_pr_auc = v_pr
            best_clf = clf
            best_params = dict(params)
            best_val_scores = v_scores

    assert best_clf is not None and best_val_scores is not None

    # Evaluate the VAL-selected model once on the held-out TEST period
    hgb_test_scores = best_clf.predict_proba(X_test)[:, 1]
    hgb_test_metrics = evaluate_fraud_scores(y_test, hgb_test_scores, test_df["ts"], daily_alert_budget=daily_alert_budget, top_k=100)
    hgb_thresh = calibrate_threshold_for_daily_budget(best_val_scores, val_df["ts"], daily_alert_budget=daily_alert_budget)
    hgb_test_metrics["val_calibrated_threshold_eval"] = evaluate_fixed_threshold(y_test, hgb_test_scores, test_df["ts"], hgb_thresh)
    LOGGER.info(
        "HistGradientBoosting TEST: PR-AUC=%.4f, ROC-AUC=%.4f, P@100=%.4f, P@%d/d=%.4f, R@%d/d=%.4f",
        hgb_test_metrics["pr_auc"], hgb_test_metrics["roc_auc"], hgb_test_metrics["precision_at_100"],
        daily_alert_budget, hgb_test_metrics["precision_at_daily_budget"],
        daily_alert_budget, hgb_test_metrics["recall_at_daily_budget"],
    )

    # 7. Secondary check: 10-fold account-disjoint CV (`acct_fold`)
    LOGGER.info("Running secondary check: 10-fold account-disjoint CV (acct_fold)...")
    acct_cv = _run_account_disjoint_cv(causal_df, best_params=best_params, daily_alert_budget=daily_alert_budget, seed=seed)

    # 8. Export compact serving artifact (<= 2 MB)
    trained_at = datetime.now(timezone.utc).isoformat()
    bundle = {
        "model_name": "HistGradientBoostingClassifier",
        "model_version": MODEL_VERSION,
        "task": "card_fraud_detection_sparkov",
        "trained_at": trained_at,
        "dataset_repo": manifest.get("dataset_repo", "tripathyShaswata/ledgerfm-demo-sparkov"),
        "dataset_license": manifest.get("license", "CC0-1.0"),
        "dataset_sha256": manifest.get("sha256"),
        "feature_columns": list(SPARKOV_FEATURE_COLS),
        "encoder": encoder,
        "model": best_clf,
        "daily_alert_budget": int(daily_alert_budget),
        "operating_threshold_val": float(hgb_thresh),
        "hyperparameters": {**best_params, "n_iter_fitted": int(best_clf.n_iter_), "random_state": seed},
    }
    artifact_path.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(bundle, artifact_path, compress=("gzip", 6))
    artifact_bytes = int(artifact_path.stat().st_size)
    if artifact_bytes > MAX_ARTIFACT_BYTES:
        raise RuntimeError(f"Serving artifact exceeded 2 MB limit: {artifact_bytes} bytes")
    LOGGER.info("Exported serving artifact to %s (%.1f KB)", artifact_path, artifact_bytes / 1024.0)

    try:
        rel_artifact_path = artifact_path.relative_to(PROJECT_ROOT).as_posix()
    except ValueError:
        rel_artifact_path = artifact_path.as_posix()

    # 9. Assemble registry entry and update models/model_registry.json
    comparison_table = [
        {"model": "Amount Z-Score Rule (Past-Only)", "type": "baseline", **z_test_metrics},
        {"model": "Isolation Forest (Train-Fit)", "type": "baseline", **iso_test_metrics},
        {"model": "HistGradientBoostingClassifier", "type": "ml", **hgb_test_metrics},
    ]

    registry_entry: dict[str, Any] = {
        "model_name": "HistGradientBoostingClassifier",
        "model_version": MODEL_VERSION,
        "task": "card_fraud_detection",
        "trained_at": trained_at,
        "evaluation_split": "test",
        "simulated_data_notice": "Trained and evaluated exclusively on simulated US credit-card transactions (Sparkov CC0-1.0); NOT Vietnamese bank data.",
        "dataset": {
            "name": manifest.get("dataset_name", "Sparkov Credit Card Fraud (LedgerFM Parquet Mirror)"),
            "repo": manifest.get("dataset_repo", "tripathyShaswata/ledgerfm-demo-sparkov"),
            "license": manifest.get("license", "CC0-1.0"),
            "license_url": manifest.get("license_url", "https://creativecommons.org/publicdomain/zero/1.0/"),
            "sha256": manifest.get("sha256"),
            "total_rows": int(len(raw_df)),
            "total_frauds": int(raw_df["label"].sum()),
            "distinct_accounts": int(raw_df["account"].nunique()),
        },
        "splits": {
            "strategy": "strict_temporal_train_val_test",
            "train": {
                "rows": int(len(train_df)),
                "frauds": int(y_train.sum()),
                "fraud_rate": round(float(y_train.mean()), 6),
                "min_ts": train_df["ts"].min().isoformat(),
                "max_ts": train_df["ts"].max().isoformat(),
            },
            "val": {
                "rows": int(len(val_df)),
                "frauds": int(y_val.sum()),
                "fraud_rate": round(float(y_val.mean()), 6),
                "min_ts": val_df["ts"].min().isoformat(),
                "max_ts": val_df["ts"].max().isoformat(),
            },
            "test": {
                "rows": int(len(test_df)),
                "frauds": int(y_test.sum()),
                "fraud_rate": round(float(y_test.mean()), 6),
                "min_ts": test_df["ts"].min().isoformat(),
                "max_ts": test_df["ts"].max().isoformat(),
            },
        },
        "feature_columns": list(SPARKOV_FEATURE_COLS),
        "encoder_summary": encoder.to_dict(),
        "hyperparameters": {**best_params, "n_iter_fitted": int(best_clf.n_iter_), "random_state": seed},
        "val_selection_trials": val_trials,
        "artifact": {
            "path": rel_artifact_path,
            "size_bytes": artifact_bytes,
            "size_kb": round(artifact_bytes / 1024.0, 1),
            "format": "joblib+gzip",
        },
        "metrics": hgb_test_metrics,
        "test_metrics": hgb_test_metrics,
        "baselines": {
            "amount_zscore_rule": z_test_metrics,
            "isolation_forest": iso_test_metrics,
        },
        "model_comparison_test": comparison_table,
        "account_disjoint_cv": acct_cv,
        "runtime_seconds": round(time.perf_counter() - t0, 2),
    }

    _update_model_registry(registry_path, registry_entry)
    LOGGER.info("Updated model registry at %s in %.1fs", registry_path, registry_entry["runtime_seconds"])
    return registry_entry


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--parquet", type=Path, default=SPARKOV_PARQUET_PATH)
    parser.add_argument("--manifest", type=Path, default=SPARKOV_MANIFEST_PATH)
    parser.add_argument("--artifact", type=Path, default=SPARKOV_ARTIFACT_PATH)
    parser.add_argument("--registry", type=Path, default=MODEL_REGISTRY_PATH)
    parser.add_argument("--daily-alert-budget", type=int, default=DEFAULT_DAILY_ALERT_BUDGET)
    parser.add_argument("--seed", type=int, default=DEFAULT_SEED)
    return parser.parse_args()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    args = parse_args()
    entry = train_and_evaluate_sparkov(
        parquet_path=args.parquet,
        manifest_path=args.manifest,
        artifact_path=args.artifact,
        registry_path=args.registry,
        daily_alert_budget=args.daily_alert_budget,
        seed=args.seed,
    )
    print(json.dumps(entry, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
