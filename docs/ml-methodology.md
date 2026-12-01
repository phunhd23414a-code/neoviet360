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

## 3. Task 2 — Expense Anomaly Detection

- **Population:** `95,807` expense transactions containing `1,276` (`1.33%`) labeled ground-truth anomalies (extreme amount spikes, 01:00–04:00 AM high-value transactions, unexpected high-value FX charges).
- **Features (10 behavioral features):** `log_amount`, `tx_hour`, `is_late_night`, `is_weekend`, `is_fx`, `user_cat_zscore`, `ratio_to_user_mean`, `ratio_to_cat_mean`, `unexpected_fx_score`, `hours_since_prev_tx`.

### Benchmark Comparison
| Model | Flagged | Precision | Recall | F1 | Precision@50 | ROC-AUC |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Rule-Based (`Z > 3` / Late-Night) | 3,821 | 0.3319 | 0.9937 | 0.4975 | 1.0000 | 0.9995 |
| **Isolation Forest (`n=220, contam=0.015`)** | **1,438** | **0.7330** | **0.8260** | **0.7767** | **1.0000** | **0.9934** |

- **Trade-off Analysis:** Rule-based thresholds achieve near-100% recall at the cost of `66.8%` false positives (`3,821` alerts). Isolation Forest cuts alert volume by `62.4%`, lifts Precision to `73.3%` and F1 by `+0.2792`, while ranking 50/50 true anomalies in the top 50 highest-risk alerts (`Precision@50 = 1.0000`).

---

## 4. Task 3 — Customer Behavioral Segmentation

- **Algorithm:** `StandardScaler` + `K-Means` (`n_init=20`, `random_state=42`).
- **Features (8 user-level features):** `avg_monthly_income`, `avg_monthly_expense`, `saving_rate`, `tx_frequency_monthly`, `avg_tx_amount`, `category_diversity`, `budget_violation_rate`, `fx_ratio`.
- **Cluster Selection (Silhouette Score):**
  - `k = 3`: `0.5182`
  - **`k = 4` (Selected): `0.4743`** — chosen over `k=3` because it cleanly separates **Lifestyle Spenders** (mid-high income, 4.7% saving rate) from **Budget-Strained** users (low income, -10.6% saving rate), which require fundamentally different banking interventions.
  - `k = 5`: `0.4397`

---

## 5. Limitations & Next Steps

- **Cold-Start Users:** Users with fewer than 3 months of history fall back to cohort/income-tier priors for spending forecasting.
- **Unsupervised Contamination Tuning:** Isolation Forest `contamination=0.015` assumes ~1.5% anomaly prevalence; production systems should calibrate decision thresholds using analyst feedback loops.
- **Model Drift Monitoring:** Future iterations should add Population Stability Index (PSI) tracking on monthly feature distributions.
