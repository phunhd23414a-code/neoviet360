# NeoViet 360 – Budget Limits & Cashflow Policy / Chính sách hạn mức ngân sách và dòng tiền

Doc ID: budget_limits_and_cashflow_policy · Category: budget_policy · Persona: Global Multi-Currency

## 1. Monthly Category Budgets / Ngân sách theo danh mục hằng tháng

- Each user sets a monthly limit per category (e.g. Food, Transport, Shopping, Rent, Travel, Entertainment).
- Spending is aggregated across all linked banks and converted to the base currency (default VND).
- The budget period runs from day 1 to the last day of the month, Vietnam time (UTC+7).
- Utilization = spent amount ÷ limit × 100%.
- Người dùng đặt hạn mức theo từng danh mục; chi tiêu được quy đổi về tiền tệ gốc.

## 2. Budget Alert Thresholds / Ngưỡng cảnh báo ngân sách

| Status | Condition | Action |
|---|---|---|
| OK | utilization < 85% | No alert |
| NEAR_LIMIT | utilization >= 85% and <= 100% | Push notification + in-app banner |
| OVER_BUDGET | utilization > 100% | Urgent alert + daily summary until month end |

- Alerts fire once per status change, not on every transaction.
- The assistant must quote the exact utilization, the remaining amount and the days left in the month.
- NEAR_LIMIT khi đã dùng từ 85% trở lên; OVER_BUDGET khi vượt quá 100% hạn mức.

## 3. Automated Budget Adjustment Guidelines / Hướng dẫn điều chỉnh ngân sách tự động

Endpoint: `PUT /api/budgets/:id` (authenticated, owner only).

- Raise a limit only when: the last 3 months average exceeds the limit by >= 10% and income is stable.
- Lower a limit only when: the category was under 60% utilization for 3 consecutive months.
- Maximum single adjustment: +/- 20% of the current limit; larger changes need a second confirmation.
- Never lower essentials (Rent, Utilities, Healthcare) below the 3-month average spend.
- Total of all category limits must not exceed 90% of average monthly net income.
- The AI assistant proposes the new value with its reasoning; the change is only applied after user approval (Human-in-the-Loop) and is logged.

Trợ lý chỉ đề xuất; thay đổi hạn mức chỉ có hiệu lực sau khi người dùng phê duyệt.

## 4. Cashflow Coaching by Segment / Huấn luyện dòng tiền theo phân khúc

Budget-Strained segment / Nhóm ngân sách căng thẳng:
- Signals: 2+ categories in NEAR_LIMIT or OVER_BUDGET, savings rate below 5%.
- Coaching: prioritize essentials, suggest a 50/30/20 rebalance, postpone non-essential purchases, set a weekly spending cap.
- Tone: supportive, concrete, no shaming; offer at most 3 actions.

Lifestyle Spender segment / Nhóm chi tiêu theo phong cách sống:
- Signals: Shopping, Dining, Entertainment, Travel exceed 45% of spending while income is healthy.
- Coaching: set category caps, automate a transfer to savings on payday, use a virtual card for subscriptions, review recurring charges monthly.
- Tone: motivating, goal-oriented (e.g. travel fund), not restrictive.

## 5. Cashflow Safety Rules / Quy tắc an toàn dòng tiền

- Keep an emergency buffer of at least 3 months of essential expenses; flag when balance falls below 1 month.
- Warn when projected month-end balance is negative, based on current daily burn rate.
- For multi-currency users, flag FX exposure when more than 40% of expenses are in a currency that is not held in income.
- Advice is informational, not financial or investment advice; never promise returns.
- Mọi lời khuyên chỉ mang tính tham khảo, không phải tư vấn đầu tư.
