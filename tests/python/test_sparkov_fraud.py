"""Unit & anti-leakage tests for the Sparkov card-fraud pipeline and artifacts."""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

import joblib
import numpy as np
import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from src.config import MODEL_REGISTRY_PATH, MODELS_DIR
from src.features.fraud_features import (
    CAUSAL_BASE_FEATURE_COLS,
    MAX_GAP_SECONDS,
    SPARKOV_FEATURE_COLS,
    SparkovCategoryChannelEncoder,
    build_sparkov_causal_features,
    derive_channel_series,
)
from src.models.train_sparkov_fraud import (
    SPARKOV_ARTIFACT_PATH,
    evaluate_fraud_scores,
    score_transactions_with_bundle,
)

SPARKOV_MANIFEST_PATH = PROJECT_ROOT / "data" / "external" / "sparkov_manifest.json"


def _make_toy_transactions() -> pd.DataFrame:
    rows = [
        # Account A — 4 transactions before cutoff t = 2020-01-05 12:00:00
        {"txn_id": 1, "ts": "2020-01-01 09:00:00", "account": "acct_A", "amount": 50.0, "category": "grocery_pos", "channel": None, "label": 0},
        {"txn_id": 2, "ts": "2020-01-01 09:30:00", "account": "acct_A", "amount": 70.0, "category": "grocery_pos", "channel": None, "label": 0},
        {"txn_id": 3, "ts": "2020-01-01 11:00:00", "account": "acct_A", "amount": 120.0, "category": "shopping_net", "channel": None, "label": 1},
        {"txn_id": 4, "ts": "2020-01-03 11:00:00", "account": "acct_A", "amount": 60.0, "category": "travel", "channel": None, "label": 0},
        # Account B — 2 transactions before cutoff
        {"txn_id": 5, "ts": "2020-01-02 23:15:00", "account": "acct_B", "amount": 300.0, "category": "misc_net", "channel": None, "label": 1},
        {"txn_id": 6, "ts": "2020-01-04 14:00:00", "account": "acct_B", "amount": 40.0, "category": "food_dining", "channel": None, "label": 0},
    ]
    return pd.DataFrame(rows)


class TestSparkovCausalFeatures(unittest.TestCase):
    def test_causal_features_invariant_to_appending_future_rows(self) -> None:
        """Proof of zero look-ahead: features at time <= t MUST NOT change when rows > t are appended."""
        df_prefix = _make_toy_transactions()

        # Fit encoder strictly on prefix (simulating train period)
        encoder = SparkovCategoryChannelEncoder(smoothing_m=5.0).fit(df_prefix)

        feat_before = build_sparkov_causal_features(df_prefix)
        feat_before = encoder.transform(feat_before)

        # Append extreme future rows strictly after cutoff t = 2020-01-05 12:00:00
        future_rows = pd.DataFrame(
            [
                {"txn_id": 101, "ts": "2020-01-05 12:00:01", "account": "acct_A", "amount": 99999.0, "category": "shopping_net", "channel": None, "label": 1},
                {"txn_id": 102, "ts": "2020-01-05 12:01:00", "account": "acct_A", "amount": 88888.0, "category": "grocery_pos", "channel": None, "label": 1},
                {"txn_id": 103, "ts": "2020-01-06 02:00:00", "account": "acct_B", "amount": 50000.0, "category": "unseen_cat_net", "channel": None, "label": 1},
                {"txn_id": 104, "ts": "2020-01-07 03:00:00", "account": "acct_C", "amount": 10000.0, "category": "travel", "channel": None, "label": 0},
            ]
        )
        # Shuffle combined rows to also verify invariance to input row ordering
        df_extended = pd.concat([df_prefix, future_rows], ignore_index=True).sample(frac=1.0, random_state=7).reset_index(drop=True)

        feat_after_all = build_sparkov_causal_features(df_extended)
        feat_after_all = encoder.transform(feat_after_all)

        before_indexed = feat_before.set_index("txn_id").sort_index()
        after_indexed = feat_after_all[feat_after_all["txn_id"].isin(df_prefix["txn_id"])].set_index("txn_id").sort_index()

        self.assertEqual(list(before_indexed.index), list(after_indexed.index))
        for col in SPARKOV_FEATURE_COLS:
            np.testing.assert_allclose(
                before_indexed[col].to_numpy(dtype=float),
                after_indexed[col].to_numpy(dtype=float),
                rtol=0.0,
                atol=1e-12,
                err_msg=f"Look-ahead leakage detected in feature '{col}' when future rows were appended!",
            )

    def test_exact_past_only_rolling_windows_and_amount_stats(self) -> None:
        df = _make_toy_transactions()
        acct_a = df[df["account"] == "acct_A"].copy()
        feat = build_sparkov_causal_features(acct_a).set_index("txn_id").sort_index()

        # txn 1 (first tx for acct_A): zero prior history
        self.assertEqual(feat.loc[1, "acct_tx_count_prev"], 0.0)
        self.assertEqual(feat.loc[1, "tx_count_1h"], 0.0)
        self.assertEqual(feat.loc[1, "tx_count_24h"], 0.0)
        self.assertEqual(feat.loc[1, "tx_count_7d"], 0.0)
        self.assertEqual(feat.loc[1, "amt_sum_24h"], 0.0)
        self.assertEqual(feat.loc[1, "acct_amt_zscore_prev"], 0.0)

        # txn 2 (+30m, amount=70, prior=[50] in same category grocery_pos)
        self.assertEqual(feat.loc[2, "acct_tx_count_prev"], 1.0)
        self.assertAlmostEqual(feat.loc[2, "secs_since_prev_tx"], 1800.0, places=6)
        self.assertEqual(feat.loc[2, "tx_count_1h"], 1.0)
        self.assertEqual(feat.loc[2, "tx_count_24h"], 1.0)
        self.assertAlmostEqual(feat.loc[2, "amt_sum_24h"], 50.0, places=6)
        self.assertAlmostEqual(feat.loc[2, "acct_amt_mean_prev"], 50.0, places=6)
        self.assertEqual(feat.loc[2, "acct_cat_count_prev"], 1.0)

        # txn 3 (+2h after txn 1, +1.5h after txn 2, amount=120, prior=[50, 70])
        self.assertEqual(feat.loc[3, "acct_tx_count_prev"], 2.0)
        self.assertAlmostEqual(feat.loc[3, "secs_since_prev_tx"], 5400.0, places=6)
        self.assertEqual(feat.loc[3, "tx_count_1h"], 0.0)
        self.assertEqual(feat.loc[3, "tx_count_24h"], 2.0)
        self.assertAlmostEqual(feat.loc[3, "amt_sum_24h"], 120.0, places=6)
        self.assertAlmostEqual(feat.loc[3, "acct_amt_mean_prev"], 60.0, places=6)
        expected_std = float(np.std([50.0, 70.0], ddof=1))
        self.assertAlmostEqual(feat.loc[3, "acct_amt_std_prev"], expected_std, places=6)
        self.assertAlmostEqual(feat.loc[3, "acct_amt_zscore_prev"], (120.0 - 60.0) / expected_std, places=6)
        self.assertEqual(feat.loc[3, "acct_cat_count_prev"], 0.0)

        # txn 4 (+2 days after txn 3): outside 24h, inside 7d
        self.assertEqual(feat.loc[4, "tx_count_1h"], 0.0)
        self.assertEqual(feat.loc[4, "tx_count_24h"], 0.0)
        self.assertEqual(feat.loc[4, "tx_count_7d"], 3.0)
        self.assertAlmostEqual(feat.loc[4, "amt_sum_24h"], 0.0, places=6)
        self.assertAlmostEqual(feat.loc[4, "amt_sum_7d"], 240.0, places=6)

    def test_channel_derivation_and_train_only_encoder_unseen_fallback(self) -> None:
        df = _make_toy_transactions()
        channels = derive_channel_series(df)
        self.assertEqual(list(channels), ["pos", "pos", "online", "other", "online", "other"])

        encoder = SparkovCategoryChannelEncoder(smoothing_m=10.0).fit(df)
        unseen_df = pd.DataFrame(
            [{"txn_id": 999, "ts": "2020-02-01 10:00:00", "account": "acct_Z", "amount": 100.0, "category": "brand_new_cat", "channel": None, "label": 0}]
        )
        transformed = encoder.transform(build_sparkov_causal_features(unseen_df))
        self.assertFalse(transformed[SPARKOV_FEATURE_COLS].isna().any().any())
        self.assertAlmostEqual(float(transformed["cat_fraud_rate_te"].iloc[0]), encoder.global_fraud_rate_, places=6)
        self.assertEqual(float(transformed["cat_freq_train"].iloc[0]), 0.0)

    def test_causal_features_invariant_across_timestamp_units(self) -> None:
        """Bug 2: datetime64[s], [ms], [us], [ns] (naive and UTC) must yield identical epoch-second features."""
        base_times = [
            "2020-01-01 00:00:00",
            "2020-01-01 01:00:00",  # +3600s (inside 1h)
            "2020-01-01 02:30:00",  # +5400s (outside 1h, inside 24h)
            "2020-01-02 01:00:00",  # +81000s (24h from row 1, outside 24h from row 0)
            "2020-01-05 01:00:00",  # +259200s (outside 24h, inside 7d)
        ]
        base_df = pd.DataFrame(
            {
                "txn_id": [1, 2, 3, 4, 5],
                "ts": base_times,
                "account": ["acct_U"] * 5,
                "amount": [50.0, 100.0, 75.0, 120.0, 40.0],
                "category": ["grocery_pos", "grocery_pos", "shopping_net", "grocery_pos", "travel"],
                "channel": [None] * 5,
            }
        )
        expected = build_sparkov_causal_features(base_df)
        np.testing.assert_allclose(
            expected["secs_since_prev_tx"].to_numpy(dtype=float),
            [MAX_GAP_SECONDS, 3600.0, 5400.0, 81000.0, 259200.0],
            rtol=0.0,
            atol=1e-12,
        )
        np.testing.assert_allclose(expected["tx_count_1h"].to_numpy(dtype=float), [0.0, 1.0, 0.0, 0.0, 0.0])
        np.testing.assert_allclose(expected["tx_count_24h"].to_numpy(dtype=float), [0.0, 1.0, 2.0, 2.0, 0.0])
        np.testing.assert_allclose(expected["tx_count_7d"].to_numpy(dtype=float), [0.0, 1.0, 2.0, 3.0, 4.0])
        np.testing.assert_allclose(expected["amt_sum_24h"].to_numpy(dtype=float), [0.0, 50.0, 150.0, 175.0, 0.0])

        for unit in ("ns", "us", "ms", "s"):
            for tz_aware in (False, True):
                df_u = base_df.copy()
                ts_series = pd.to_datetime(base_times, utc=tz_aware).as_unit(unit)
                df_u["ts"] = ts_series
                feat_u = build_sparkov_causal_features(df_u)
                for col in CAUSAL_BASE_FEATURE_COLS:
                    np.testing.assert_allclose(
                        feat_u[col].to_numpy(dtype=float),
                        expected[col].to_numpy(dtype=float),
                        rtol=0.0,
                        atol=1e-12,
                        err_msg=f"Mismatch for unit={unit}, tz_aware={tz_aware}, col={col}",
                    )

    def test_same_timestamp_rows_strict_past_only_and_order_independent(self) -> None:
        """Bug 3: strict t' < t excludes same-second rows and is invariant to input order without numeric txn_id."""
        df = pd.DataFrame(
            [
                # Two rows at t0 (first timestamp for acct_S)
                {"row_tag": "t0_a", "ts": "2020-01-01 10:00:00", "account": "acct_S", "amount": 50.0, "category": "grocery_pos", "channel": None},
                {"row_tag": "t0_b", "ts": "2020-01-01 10:00:00", "account": "acct_S", "amount": 150.0, "category": "grocery_pos", "channel": None},
                # Three rows at t1 = t0 + 1800s (two same category, one different)
                {"row_tag": "t1_a", "ts": "2020-01-01 10:30:00", "account": "acct_S", "amount": 80.0, "category": "grocery_pos", "channel": None},
                {"row_tag": "t1_b", "ts": "2020-01-01 10:30:00", "account": "acct_S", "amount": 120.0, "category": "grocery_pos", "channel": None},
                {"row_tag": "t1_c", "ts": "2020-01-01 10:30:00", "account": "acct_S", "amount": 200.0, "category": "shopping_net", "channel": None},
                # One row at t2 = t1 + 3600s
                {"row_tag": "t2_a", "ts": "2020-01-01 11:30:00", "account": "acct_S", "amount": 100.0, "category": "grocery_pos", "channel": None},
            ]
        )

        feat = build_sparkov_causal_features(df).set_index("row_tag")

        # Both t0 rows must have ZERO prior history (must not see each other)
        for tag in ("t0_a", "t0_b"):
            self.assertEqual(feat.loc[tag, "acct_tx_count_prev"], 0.0)
            self.assertEqual(feat.loc[tag, "acct_amt_mean_prev"], 0.0)
            self.assertEqual(feat.loc[tag, "acct_amt_std_prev"], 0.0)
            self.assertEqual(feat.loc[tag, "acct_amt_max_prev"], 0.0)
            self.assertEqual(feat.loc[tag, "acct_cat_count_prev"], 0.0)
            self.assertEqual(feat.loc[tag, "tx_count_1h"], 0.0)
            self.assertEqual(feat.loc[tag, "tx_count_24h"], 0.0)
            self.assertEqual(feat.loc[tag, "tx_count_7d"], 0.0)
            self.assertEqual(feat.loc[tag, "amt_sum_24h"], 0.0)
            self.assertEqual(feat.loc[tag, "amt_sum_7d"], 0.0)
            self.assertEqual(feat.loc[tag, "secs_since_prev_tx"], MAX_GAP_SECONDS)

        # All three t1 rows must see ONLY the two t0 rows (50, 150)
        expected_std_t0 = float(np.std([50.0, 150.0], ddof=1))
        for tag, amt, exp_cat_cnt in (("t1_a", 80.0, 2.0), ("t1_b", 120.0, 2.0), ("t1_c", 200.0, 0.0)):
            self.assertEqual(feat.loc[tag, "acct_tx_count_prev"], 2.0)
            self.assertAlmostEqual(feat.loc[tag, "acct_amt_mean_prev"], 100.0, places=6)
            self.assertAlmostEqual(feat.loc[tag, "acct_amt_std_prev"], expected_std_t0, places=6)
            self.assertAlmostEqual(feat.loc[tag, "acct_amt_max_prev"], 150.0, places=6)
            self.assertAlmostEqual(feat.loc[tag, "secs_since_prev_tx"], 1800.0, places=6)
            self.assertEqual(feat.loc[tag, "tx_count_1h"], 2.0)
            self.assertEqual(feat.loc[tag, "tx_count_24h"], 2.0)
            self.assertAlmostEqual(feat.loc[tag, "amt_sum_24h"], 200.0, places=6)
            self.assertEqual(feat.loc[tag, "acct_cat_count_prev"], exp_cat_cnt)
            self.assertAlmostEqual(feat.loc[tag, "acct_amt_ratio_prev"], amt / 100.0, places=6)
            self.assertAlmostEqual(feat.loc[tag, "acct_cat_amt_ratio_prev"], amt / 100.0, places=6)

        # t2 row sees all 5 strictly prior rows (t0 + t1), with only t1 (3 rows) within 1h
        self.assertEqual(feat.loc["t2_a", "acct_tx_count_prev"], 5.0)
        self.assertAlmostEqual(feat.loc["t2_a", "secs_since_prev_tx"], 3600.0, places=6)
        self.assertEqual(feat.loc["t2_a", "tx_count_1h"], 3.0)
        self.assertEqual(feat.loc["t2_a", "tx_count_24h"], 5.0)
        self.assertAlmostEqual(feat.loc["t2_a", "amt_sum_24h"], 600.0, places=6)
        self.assertEqual(feat.loc["t2_a", "acct_cat_count_prev"], 4.0)
        self.assertAlmostEqual(feat.loc["t2_a", "acct_cat_amt_ratio_prev"], 100.0 / 100.0, places=6)

        # Order independence without txn_id (reversed and shuffled) AND with non-numeric UUID txn_ids
        df_rev = df.iloc[::-1].reset_index(drop=True)
        feat_rev = build_sparkov_causal_features(df_rev).set_index("row_tag").loc[feat.index]
        df_uuid = df.sample(frac=1.0, random_state=13).reset_index(drop=True)
        df_uuid["txn_id"] = [f"uuid-{i}" for i in range(len(df_uuid))]
        feat_uuid = build_sparkov_causal_features(df_uuid).set_index("row_tag").loc[feat.index]

        for label, other in (("reversed_no_txn_id", feat_rev), ("shuffled_uuid_txn_id", feat_uuid)):
            for col in CAUSAL_BASE_FEATURE_COLS:
                np.testing.assert_allclose(
                    other[col].to_numpy(dtype=float),
                    feat[col].to_numpy(dtype=float),
                    rtol=0.0,
                    atol=0.0,
                    err_msg=f"Order dependence detected ({label}) in column '{col}'",
                )


class TestSparkovEvaluationMath(unittest.TestCase):
    def test_evaluate_fraud_scores_daily_budget_and_precision_at_k(self) -> None:
        # 2 days, 4 rows per day, budget = 2 alerts/day -> 4 total alerts
        y_true = np.array([1, 0, 1, 0, 1, 1, 0, 0], dtype=int)
        scores = np.array([0.95, 0.80, 0.20, 0.10, 0.90, 0.85, 0.30, 0.05], dtype=float)
        dates = pd.to_datetime(
            [
                "2020-09-01", "2020-09-01", "2020-09-01", "2020-09-01",
                "2020-09-02", "2020-09-02", "2020-09-02", "2020-09-02",
            ]
        )
        m = evaluate_fraud_scores(y_true, scores, dates, daily_alert_budget=2, top_k=4)
        # Day 1 top 2: idx 0 (1), idx 1 (0) -> 1 TP; Day 2 top 2: idx 4 (1), idx 5 (1) -> 2 TP
        # Total flagged = 4, TP = 3, total positives = 4 -> precision=0.75, recall=0.75
        self.assertAlmostEqual(m["precision_at_daily_budget"], 0.75, places=4)
        self.assertAlmostEqual(m["recall_at_daily_budget"], 0.75, places=4)
        self.assertEqual(m["flagged_at_daily_budget"], 4)
        # Top 4 overall scores: idx 0 (1), idx 4 (1), idx 5 (1), idx 1 (0) -> P@4 = 0.75
        self.assertAlmostEqual(m["precision_at_k"], 0.75, places=4)
        self.assertGreater(m["roc_auc"], 0.8)
        self.assertGreater(m["pr_auc"], 0.8)


class TestSparkovProductionArtifacts(unittest.TestCase):
    def test_manifest_exists_and_records_sha256_rows_and_license(self) -> None:
        self.assertTrue(SPARKOV_MANIFEST_PATH.is_file(), f"Missing {SPARKOV_MANIFEST_PATH}")
        manifest = json.loads(SPARKOV_MANIFEST_PATH.read_text(encoding="utf-8"))
        self.assertEqual(manifest["license"], "CC0-1.0")
        self.assertEqual(manifest["dataset_repo"], "tripathyShaswata/ledgerfm-demo-sparkov")
        self.assertEqual(len(manifest["sha256"]), 64)
        self.assertGreater(manifest["row_count"], 1_000_000)

    def test_serving_artifact_under_2mb_and_scores_samples(self) -> None:
        self.assertTrue(SPARKOV_ARTIFACT_PATH.is_file(), f"Missing serving artifact {SPARKOV_ARTIFACT_PATH}")
        size_bytes = SPARKOV_ARTIFACT_PATH.stat().st_size
        self.assertLessEqual(size_bytes, 2 * 1024 * 1024, f"Serving artifact too large: {size_bytes} bytes > 2 MB")

        bundle = joblib.load(SPARKOV_ARTIFACT_PATH)
        self.assertIn("model", bundle)
        self.assertIn("encoder", bundle)
        self.assertEqual(bundle["feature_columns"], SPARKOV_FEATURE_COLS)

        probs = score_transactions_with_bundle(_make_toy_transactions(), bundle)
        self.assertEqual(len(probs), 6)
        self.assertTrue(np.all(np.isfinite(probs)))
        self.assertTrue(np.all((probs >= 0.0) & (probs <= 1.0)))

    def test_registry_contains_sparkov_test_metrics_and_baselines(self) -> None:
        self.assertTrue(MODEL_REGISTRY_PATH.is_file(), f"Missing {MODEL_REGISTRY_PATH}")
        reg = json.loads(MODEL_REGISTRY_PATH.read_text(encoding="utf-8"))
        self.assertIn("card_fraud_sparkov", reg["models"])
        entry = reg["models"]["card_fraud_sparkov"]
        self.assertEqual(entry["dataset"]["license"], "CC0-1.0")
        self.assertEqual(entry["evaluation_split"], "test")
        self.assertIn("test_metrics", entry)
        self.assertIn("baselines", entry)
        self.assertIn("amount_zscore_rule", entry["baselines"])
        self.assertIn("isolation_forest", entry["baselines"])
        self.assertIn("account_disjoint_cv", entry)
        for metric_key in ("pr_auc", "roc_auc", "precision_at_100", "precision_at_daily_budget", "recall_at_daily_budget"):
            self.assertIn(metric_key, entry["test_metrics"])
            self.assertGreaterEqual(entry["test_metrics"][metric_key], 0.0)
            self.assertLessEqual(entry["test_metrics"][metric_key], 1.0)
        # Model must beat both baselines on TEST PR-AUC
        self.assertGreater(entry["test_metrics"]["pr_auc"], entry["baselines"]["amount_zscore_rule"]["pr_auc"])
        self.assertGreater(entry["test_metrics"]["pr_auc"], entry["baselines"]["isolation_forest"]["pr_auc"])


if __name__ == "__main__":
    unittest.main()
