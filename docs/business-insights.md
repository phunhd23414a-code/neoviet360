# NeoViet 360 — Executive Business & Data Analysis Insights

**Dataset Analyzed:** `v2.0-synthetic-star-schema` (`2025-06-01` to `2026-11-30`, 18 months, 200 users, 571 multi-bank accounts, **99,201 transactions**).  
**SQL Backing:** `analytics/sql/01_monthly_cashflow.sql` through `10_customer_segments.sql`.

---

## 1. Platform Financial Health Snapshot

| Executive KPI | Measured Value | Interpretation |
| --- | ---: | --- |
| Total Platform Income | **124.04 tỷ VND** | Steady base across salary paydays + freelance inflows |
| Total Platform Expense | **94.18 tỷ VND** | Driven by Food/Dining, Housing/Rent, and Lifestyle categories |
| Net Cashflow | **+29.85 tỷ VND** | Healthy aggregate liquidity, masking bimodal segment risk |
| Weighted Saving Rate | **24.07%** | Strong average, but 24.0% of users run negative savings (-10.6%) |
| Multi-Currency FX Share | **6.82%** of volume | Concentrated heavily in Global Professionals (31.6% of their volume) |
| Budget Overrun Users | **55.5%** | Over half of users go over budget in 35% or more of their monthly category checks (one check = one user, one category, one month) |
| Cohort Retention (M5) | **94.2%** | High product stickiness across recurring banking workflows |

---

## 2. Six Actionable BA / DA Findings & Product Recommendations

### Finding 1 — Food & Dining Leads Category Spend While Budget Overruns Are Widespread
- **Evidence:** `FOOD_DINING` accounts for **18.49% of total spending (17.42 tỷ VND)**, and **55.5%** of users go over budget in at least 35% of their monthly category checks. Actual spending is more than 5% above plan in 5 categories.
- **Business Recommendation:** Introduce real-time **80% budget threshold push notifications** and an automated first-of-month budget rebalancing wizard in NeoViet 360.

### Finding 2 — Pronounced Weekend & Holiday/Tet Seasonality
- **Evidence:** Average daily spending rises **+24.9% on weekends** (Sat–Sun) compared to weekdays, and peak holiday/Tet months (Jan–Feb, Nov–Dec) average **+32.2% higher expense** than regular months (saving rate compresses to `14.85%–15.66%` in Nov–Dec before bonus inflows in Jan).
- **Business Recommendation:** Launch a **"Tet & Holiday Smart Pocket"** auto-transfer rule (routing 5% of salary starting September) paired with weekend dining/retail cashback incentives.

### Finding 3 — Global Multi-Currency Professionals Are the High-Value Growth Engine
- **Evidence:** K-Means identifies **37 Global Multi-Currency Professionals (18.5% of users)** earning **77.4M VND/month** with a **31.0% saving rate**. They execute **23.4% of transactions in foreign currencies** (`USD`, `EUR`, `SGD`, `JPY`), driving the majority of cross-border volume (`USD` leads at `3.62%` of total platform volume).
- **Business Recommendation:** Package **NeoViet Premier Multi-Currency** across the 3-bank alliance (NeoViet VN + GlobalBank US/EU + AsiaLink SG/JP) with 0% FX markup up to 100M VND/month, auto-rate lock alerts, and airport lounge perks.

### Finding 4 — Bimodal Financial Wellness Requires Segmented Lifecycle Strategy
- **Evidence:** K-Means (`k=4`, `Silhouette = 0.4743`) reveals four sharply distinct behavioral segments:
  1. **Disciplined Savers (29.0% — 58 users):** 39.3M VND income, **44.1% saving rate**, only 12.3% budget violation → *Target for Auto-Invest ETFs & tiered term deposits.*
  2. **Lifestyle Spenders (28.5% — 57 users):** 36.3M VND income, **4.7% saving rate**, **93.5% budget violation** → *Target for round-up savings & weekend spend nudges.*
  3. **Budget-Strained (24.0% — 48 users):** 15.9M VND income, **-10.6% saving rate**, **91.7% budget violation** → *Target for AI Cashflow Coach, soft category caps & micro-emergency pockets.*
  4. **Global Professionals (18.5% — 37 users):** 77.4M VND income, **31.0% saving rate**, **23.4% FX tx share** → *Target for Premier FX & wealth management.*

### Finding 5 — Predictive Cashflow Planning Outperforms Naive Rules by 25.37%
- **Evidence:** On a strictly held-out 4-month temporal test window, Ridge Regression forecasts next-month user spending with **MAE = 5.70M VND** (`R² = 0.6366`, `MAPE = 17.94%`), outperforming Last-Month Naive by **-25.37%**. Platform expenditure over the next 3 months (`2026-12` to `2027-02`) is projected at **17.33 tỷ VND** (`5.54B` → `5.74B` → `6.04B VND`).
- **Business Recommendation:** Embed personalized 30-day predicted expenditure into the Dashboard and notify users when projected bill obligations exceed current account balance.

### Finding 6 — Machine Learning Cuts Fraud/Anomaly Alert Fatigue by 62%
- **Evidence:** A rule-based threshold (`Z > 3` / late-night) flags **3,821** alerts (`Precision = 33.2%`), overwhelming ops teams with false positives. Isolation Forest reduces total alerts by **62.4%** to **1,438** while lifting **Precision to 73.3%**, **F1 to 0.7767**, and maintaining **100% Precision@50** (`ROC-AUC = 0.9934`), with **548** high-risk alerts prioritized.
- **Business Recommendation:** Trigger biometric step-up 2FA automatically for transactions with `risk_score >= 82/100` (extreme spend multiplier, 01:00–04:00 AM high-value debit, or atypical FX charge).

---

## 3. Analytical Limitations

- **Synthetic Data Distribution:** Behavioral patterns and anomaly rates (`1.33%`) were engineered to mirror realistic consumer banking dynamics; production deployment requires recalibration on real historical transaction logs and chargeback labels.
- **Merchant Granularity:** Transactions carry category and channel metadata rather than MCC/merchant IDs, limiting merchant-level churn or brand-affinity modeling.
