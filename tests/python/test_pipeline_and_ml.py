"""Automated unit & integration tests for NeoViet360 DE ETL, Data Quality, Feature Engineering, and ML."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from src.config import ALL_CATEGORIES, MODEL_REGISTRY_PATH, SNAPSHOT_PATH
from src.data_generation.generate_dataset import build_dataset, generate_and_save
from src.features.build_features import (
    ANOMALY_FEATURE_COLS,
    FORECAST_FEATURE_COLS,
    SEGMENTATION_FEATURE_COLS,
    build_anomaly_features,
    build_forecasting_features,
    build_segmentation_features,
)
from src.pipeline.data_quality import run_data_quality_checks
from src.pipeline.extract import extract_from_csv
from src.pipeline.transform import build_star_schema


class TestSyntheticDataGeneration(unittest.TestCase):
    def test_determinism_and_schema(self) -> None:
        ds1 = build_dataset(user_count=12, start_date_str="2025-06-01", end_date_str="2026-05-31", seed=42)
        ds2 = build_dataset(user_count=12, start_date_str="2025-06-01", end_date_str="2026-05-31", seed=42)

        self.assertEqual(len(ds1["users"]), 12)
        self.assertEqual(ds1["users"], ds2["users"])
        self.assertEqual(ds1["accounts"], ds2["accounts"])
        self.assertEqual(ds1["budgets"], ds2["budgets"])
        self.assertEqual(ds1["transactions"], ds2["transactions"])

        # Verify categories, currencies, and ground-truth anomaly labels exist
        tx_df = pd.DataFrame(ds1["transactions"])
        self.assertTrue(set(tx_df["category"].unique()).issubset(set(ALL_CATEGORIES)))
        self.assertIn("VND", set(tx_df["currency"].unique()))
        self.assertGreater(int(tx_df["is_anomaly_true"].sum()), 0)
        self.assertTrue((tx_df["amount"] > 0).all())
        self.assertTrue((tx_df["amount_vnd"] > 0).all())


class TestDataQualityChecks(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._tmpdir = tempfile.TemporaryDirectory()
        cls.tmp_path = Path(cls._tmpdir.name)
        generate_and_save(
            user_count=15,
            start_date_str="2025-06-01",
            end_date_str="2026-11-30",
            seed=42,
            output_dir=cls.tmp_path,
        )
        cls.raw = extract_from_csv(cls.tmp_path)

    @classmethod
    def tearDownClass(cls) -> None:
        cls._tmpdir.cleanup()

    def test_clean_dataset_passes_100_percent(self) -> None:
        scorecard = run_data_quality_checks(
            users=self.raw["users"],
            accounts=self.raw["accounts"],
            budgets=self.raw["budgets"],
            transactions=self.raw["transactions"],
            min_users=10,
            min_transactions=100,
        )
        self.assertEqual(scorecard["status"], "PASS")
        self.assertEqual(scorecard["passed_checks"], scorecard["total_checks"])
        self.assertEqual(scorecard["score_pct"], 100.0)

    def test_catches_injected_bad_rows(self) -> None:
        bad_tx = self.raw["transactions"].copy()

        # Inject 1) null amount, 2) negative amount, 3) future timestamp,
        # 4) invalid category, 5) orphan user_id, 6) duplicate transaction id
        bad_tx.loc[0, "amount"] = np.nan
        bad_tx.loc[1, "amount"] = -500_000.0
        bad_tx.loc[1, "amount_vnd"] = -500_000.0
        bad_tx.loc[2, "created_at"] = pd.Timestamp(datetime.now(timezone.utc) + timedelta(days=30))
        bad_tx.loc[3, "category"] = "INVALID_CATEGORY_XYZ"
        bad_tx.loc[4, "user_id"] = "orphan-user-99999"
        bad_tx.loc[5, "id"] = bad_tx.loc[6, "id"]

        scorecard = run_data_quality_checks(
            users=self.raw["users"],
            accounts=self.raw["accounts"],
            budgets=self.raw["budgets"],
            transactions=bad_tx,
            min_users=10,
            min_transactions=100,
        )
        self.assertEqual(scorecard["status"], "FAIL")
        checks_by_id = {c["id"]: c for c in scorecard["checks"]}
        self.assertFalse(checks_by_id["dq_null_critical_fields"]["passed"])
        self.assertFalse(checks_by_id["dq_positive_amounts"]["passed"])
        self.assertFalse(checks_by_id["dq_no_future_timestamps"]["passed"])
        self.assertFalse(checks_by_id["dq_valid_category_enum"]["passed"])
        self.assertFalse(checks_by_id["dq_ref_integrity_users"]["passed"])
        self.assertFalse(checks_by_id["dq_duplicate_tx_id"]["passed"])


class TestStarSchemaAndFeatureEngineering(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._tmpdir = tempfile.TemporaryDirectory()
        cls.tmp_path = Path(cls._tmpdir.name)
        generate_and_save(
            user_count=20,
            start_date_str="2025-06-01",
            end_date_str="2026-11-30",
            seed=42,
            output_dir=cls.tmp_path,
        )
        cls.raw = extract_from_csv(cls.tmp_path)

    @classmethod
    def tearDownClass(cls) -> None:
        cls._tmpdir.cleanup()

    def test_star_schema_reconciles_totals(self) -> None:
        star = build_star_schema(
            self.raw["users"], self.raw["accounts"], self.raw["budgets"], self.raw["transactions"]
        )
        raw_exp = float(self.raw["transactions"].loc[self.raw["transactions"]["type"] == "EXPENSE", "amount_vnd"].sum())
        monthly_exp = float(star["fact_monthly_spending"]["total_expense"].sum())
        self.assertAlmostEqual(raw_exp, monthly_exp, delta=1.0)
        self.assertEqual(len(star["monthly_spending"]), 18)

    def test_forecasting_features_no_nan_and_strict_temporal_split(self) -> None:
        fc = build_forecasting_features(self.raw["transactions"], self.raw["users"], train_months_count=14)
        train_df = fc["train_df"]
        test_df = fc["test_df"]

        self.assertGreater(len(train_df), 0)
        self.assertGreater(len(test_df), 0)
        self.assertFalse(train_df[FORECAST_FEATURE_COLS].isna().any().any())
        self.assertFalse(test_df[FORECAST_FEATURE_COLS].isna().any().any())
        # Strict temporal order: zero future leakage
        self.assertLess(train_df["month_str"].max(), test_df["month_str"].min())

        # Verify lag_1m_expense matches the exact prior month's total_expense for a user
        sample_uid = train_df["user_id"].iloc[0]
        user_panel = fc["panel"][fc["panel"]["user_id"] == sample_uid].sort_values("month_str").reset_index(drop=True)
        if len(user_panel) >= 4:
            self.assertAlmostEqual(
                float(user_panel.loc[3, "lag_1m_expense"]),
                float(user_panel.loc[2, "total_expense"]),
                places=4,
            )
            expected_roll3 = float(user_panel.loc[0:2, "total_expense"].mean())
            self.assertAlmostEqual(
                float(user_panel.loc[3, "rolling_3m_mean_expense"]),
                expected_roll3,
                places=4,
            )

    def test_anomaly_and_segmentation_features_have_no_nans(self) -> None:
        anom = build_anomaly_features(self.raw["transactions"])
        self.assertFalse(anom["df"][ANOMALY_FEATURE_COLS].isna().any().any())

        seg = build_segmentation_features(self.raw["transactions"], self.raw["users"], self.raw["budgets"])
        self.assertEqual(len(seg["df"]), len(self.raw["users"]))
        self.assertFalse(seg["df"][SEGMENTATION_FEATURE_COLS].isna().any().any())


class TestProductionArtifacts(unittest.TestCase):
    def test_analytics_snapshot_contract_and_size(self) -> None:
        self.assertTrue(SNAPSHOT_PATH.is_file(), f"Missing {SNAPSHOT_PATH}")
        size_bytes = SNAPSHOT_PATH.stat().st_size
        self.assertLess(size_bytes, 250_000, f"Snapshot too large ({size_bytes} bytes >= 250 KB)")

        with SNAPSHOT_PATH.open("r", encoding="utf-8") as f:
            snap = json.load(f)

        required_top_keys = {
            "generated_at",
            "dataset_version",
            "data_source",
            "row_counts",
            "summary",
            "data_quality",
            "monthly_spending",
            "category_breakdown",
            "fx_breakdown",
            "cohort_retention",
            "anomalies",
            "forecast",
            "user_segments",
            "business_insights",
        }
        self.assertTrue(required_top_keys.issubset(set(snap.keys())))
        self.assertEqual(snap["data_source"], "synthetic_star_schema_v2")
        self.assertGreaterEqual(snap["row_counts"]["users"], 200)
        self.assertGreaterEqual(snap["row_counts"]["transactions"], 60_000)
        self.assertEqual(snap["row_counts"]["months"], 18)
        self.assertEqual(snap["data_quality"]["status"], "PASS")
        self.assertEqual(snap["data_quality"]["score_pct"], 100.0)
        self.assertEqual(len(snap["monthly_spending"]), 18)
        self.assertGreaterEqual(len(snap["category_breakdown"]), 12)
        self.assertEqual(snap["forecast"]["horizon_months"], 3)
        self.assertEqual(snap["user_segments"]["k"], 4)
        self.assertGreater(snap["user_segments"]["silhouette_score"], 0.35)
        self.assertGreater(snap["anomalies"]["summary"]["f1"], 0.5)
        self.assertGreaterEqual(len(snap["anomalies"]["top_alerts"]), 20)
        self.assertGreaterEqual(len(snap["business_insights"]), 5)

    def test_model_registry_contract(self) -> None:
        self.assertTrue(MODEL_REGISTRY_PATH.is_file(), f"Missing {MODEL_REGISTRY_PATH}")
        with MODEL_REGISTRY_PATH.open("r", encoding="utf-8") as f:
            reg = json.load(f)

        self.assertIn("models", reg)
        for task_key in ("spending_forecasting", "anomaly_detection", "customer_segmentation"):
            self.assertIn(task_key, reg["models"])
            entry = reg["models"][task_key]
            self.assertIn("metrics", entry)
            self.assertIn("feature_columns", entry)
            self.assertIn("hyperparameters", entry)


if __name__ == "__main__":
    unittest.main()
