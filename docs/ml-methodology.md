# NeoViet 360 — Machine Learning Methodology & Evaluation

All training, validation, and model registration steps are deterministic (`random_state=42`), implemented in `src/features/build_features.py` and `src/models/train_all.py`, and logged in `models/model_registry.json`.

---

## 1. Anti-Leakage & Evaluation Principles

1. **Baselines First:** Every ML task is benchmarked against simple, transparent heuristics before selecting an ML model.
2. **Strict Temporal Split for Forecasting:** User-month forecasting features use strictly past lag/rolling windows (`t-1`, `t-2`, `t-3`). Training uses months `2025-09` through `2026-07` (`1,826` user-month rows); testing uses strictly future months `2026-08` through `2026-11` (`689` rows). **Zero future data leaks into training or scaling.**
3. **Offline Training, Fast API Serving:** Models are never re-trained inside Express API requests. Batch pipeline runs emit `models/model_registry.json` and `data/analytics_snapshot.json` for sub-50ms serving.

---

## 2. Task 1 — Monthly Spending Forecasting

- **Target:** Next-month total expense (`amount_vnd`) per user.
- **Features (14 leak-free features):** `lag_1m_expense`, `lag_2m_expense`, `lag_3m_expense`, `rolling_3m_mean_expense`, `rolling_3m_std_expense`, `lag_1m_income`, `lag_1m_tx_count`, `lag_1m_weekend_ratio`, `lag_1m_recurring_ratio`, `lag_1m_category_entropy`, `month_sin`, `month_cos`, `is_holiday_month`, `user_income_monthly`.

### Held-Out Temporal Test Results (`2026-08` – `2026-11`)
| Model | Type | MAE (VND) | RMSE (VND) | MAPE (%) | R² |
| --- | --- | ---: | ---: | ---: | ---: |
| Last-Month Naive | Baseline | 7,640,414 | 13,931,557 | 23.01% | 0.3767 |
| 3-Month Moving Average | Baseline | 6,560,430 | 11,813,535 | 19.58% | 0.5518 |
| **Ridge Regression (`alpha=15.0`)** | **ML (Winner)** | **5,701,825** | **10,637,260** | **17.94%** | **0.6366** |
| Random Forest (`180 trees, depth=10`) | ML | 5,762,440 | 10,665,559 | 17.89% | 0.6347 |
| Gradient Boosting (`180 trees, lr=0.05`) | ML | 5,779,157 | 10,854,121 | 17.64% | 0.6216 |

- **Why Ridge Won:** Regularized linear regression captures the strong linear persistence of rolling 3-month spending and income baselines without overfitting on 1,826 user-month rows, reducing MAE by **25.37%** over Last-Month Naive while remaining highly interpretable and fast.

---

## 3. Task 2A — Expense Anomaly Detection (Rule-Generated Synthetic Labels)

> **Evaluation Caveat (Circular Synthetic Labels):** This legacy benchmark evaluates detectors against anomaly labels injected by NeoViet360's own synthetic data generator (`src/data_generation/generate_dataset.py`) using rules (high Z-score, 01:00–04:00 AM spikes, unexpected FX) that directly mirror the Rule-Based baseline. Consequently, the Rule-Based ROC-AUC of `0.9995` is **circular** and measures recovery of our own synthetic injection rules rather than real-world fraud detection performance. For an independently labelled fraud benchmark, see **Task 2B (Sparkov)** below and `docs/FRAUD_MODEL_CARD.md`.

- **Population:** `95,807` expense transactions containing `1,276` (`1.33%`) rule-generated synthetic anomalies (extreme amount spikes, 01:00–04:00 AM high-value transactions, unexpected high-value FX charges).
- **Features (10 behavioral features):** `log_amount`, `tx_hour`, `is_late_night`, `is_weekend`, `is_fx`, `user_cat_zscore`, `ratio_to_user_mean`, `ratio_to_cat_mean`, `unexpected_fx_score`, `hours_since_prev_tx`.

### Benchmark Comparison (Rule-Generated Labels)
| Model | Flagged | Precision | Recall | F1 | Precision@50 | ROC-AUC |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Rule-Based (`Z > 3` / Late-Night) | 3,821 | 0.3319 | 0.9937 | 0.4975 | 1.0000 | 0.9995 |
| **Isolation Forest (`n=220, contam=0.015`)** | **1,438** | **0.7330** | **0.8260** | **0.7767** | **1.0000** | **0.9934** |

- **Trade-off Analysis:** On these rule-generated labels, threshold rules achieve near-100% recall at the cost of `66.8%` false positives (`3,821` alerts), while Isolation Forest reduces alert volume by `62.4%` (`F1 = 0.7767`). Because labels are rule-generated, this section is retained strictly as an internal anomaly-scoring demo and **not** as an independent fraud benchmark.

---

## 4. Task 2B — Card-Fraud Detection on Sparkov (Independent Simulator Labels)

To replace circular rule-generated labels with an independent, honestly evaluated benchmark, we trained and evaluated a supervised card-fraud model (`src/features/fraud_features.py`, `src/models/train_sparkov_fraud.py`, full details in `docs/FRAUD_MODEL_CARD.md`) on the public **Sparkov** dataset (`tripathyShaswata/ledgerfm-demo-sparkov`, `sparkov.parquet`, **CC0-1.0**, `1,852,394` rows, `9,651` frauds across `999` accounts, manifest at `data/external/sparkov_manifest.json`).

- **Strictly Past-Only Features (30 features, zero look-ahead):** Per-account expanding amount stats (mean, std, z-score, ratio, max), inter-transaction gap (fixed sentinel, no global median), hour/weekday encodings, strictly prior rolling-window counts/spend (`1h`, `24h`, `7d`), and train-only smoothed `category`/`channel` encodings (`SparkovCategoryChannelEncoder`). Invariance to appending future rows is proven by unit test (`tests/python/test_sparkov_fraud.py`).
- **Strict Temporal Split:**
  - **Train:** `2019-01-01` – `2020-04-07` (`1,111,436` rows, `6,401` frauds)
  - **Val:** `2020-04-07` – `2020-08-25` (`370,479` rows, `1,901` frauds) — used exclusively for hyperparameter selection and threshold calibration
  - **Test:** `2020-08-25` – `2020-12-31` (`370,479` rows, `1,349` frauds = `0.3641%`, `129` days) — reported below

### Held-Out Temporal TEST Results (Fixed Daily Alert Budget = 25 alerts/day)
| Model | Type | PR-AUC | ROC-AUC | Precision@100 | Precision@25/day | Recall@25/day |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Amount Z-Score Rule (Past-Only) | Baseline | 0.1055 | 0.8122 | 0.0100 | 0.1594 | 0.3810 |
| Isolation Forest (`n=220, contam=0.015`, train-fit) | Baseline | 0.1364 | 0.9163 | 0.0900 | 0.2214 | 0.5293 |
| **HistGradientBoostingClassifier** | **ML** | **0.9655** | **0.9995** | **1.0000** | **0.3972** | **0.9496** |

- **Why Baselines Collapse on Independent Labels:** Unlike on circular rule-generated labels (where Z-score got `0.9995` ROC-AUC), on independent Sparkov labels the past-only Z-score baseline achieves only `0.1055` PR-AUC (`0.0100` P@100) and train-fitted Isolation Forest achieves `0.1364` PR-AUC (`0.0900` P@100). Supervised `HistGradientBoostingClassifier` lifts TEST PR-AUC to `0.9655` and captures `94.96%` (`1,281 / 1,349`) of frauds within the 25-alerts/day queue.
- **Secondary Check — 10-Fold Account-Disjoint CV (`acct_fold`, 0% account overlap):** Mean PR-AUC **`0.9778 ± 0.0034`**, mean ROC-AUC **`0.9997 ± 0.0001`**, pooled OOF PR-AUC **`0.9776`** (vs pooled OOF Z-score PR-AUC `0.1187`).
- **Serving Artifact & Limitations:** Exported to `models/sparkov_fraud_hgb.joblib` (`788.7 KB` <= 2 MB) and registered under `models.card_fraud_sparkov` in `models/model_registry.json`. **Limitation:** Sparkov is **US synthetic card data**, not Vietnamese bank data, and its simulator regularity yields much higher PR-AUC than real adversarial production streams; the Insights UI displays these metrics offline only with explicit simulation labelling.

---

## 5. Task 3 — Customer Behavioral Segmentation

- **Algorithm:** `StandardScaler` + `K-Means` (`n_init=20`, `random_state=42`).
- **Features (8 user-level features):** `avg_monthly_income`, `avg_monthly_expense`, `saving_rate`, `tx_frequency_monthly`, `avg_tx_amount`, `category_diversity`, `budget_violation_rate`, `fx_ratio`.
- **Cluster Selection (Silhouette Score):**
  - `k = 3`: `0.5182`
  - **`k = 4` (Selected): `0.4743`** — chosen over `k=3` because it cleanly separates **Lifestyle Spenders** (mid-high income, 4.7% saving rate) from **Budget-Strained** users (low income, -10.6% saving rate), which require fundamentally different banking interventions.
  - `k = 5`: `0.4397`

---

## 6. Limitations & Next Steps

- **Cold-Start Users:** Users with fewer than 3 months of history fall back to cohort/income-tier priors for spending forecasting.
- **Unsupervised Contamination Tuning:** Isolation Forest `contamination=0.015` assumes ~1.5% anomaly prevalence; production systems should calibrate decision thresholds using analyst feedback loops.
- **Model Drift Monitoring:** Future iterations should add Population Stability Index (PSI) tracking on monthly feature distributions.
