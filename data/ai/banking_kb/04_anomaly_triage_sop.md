# NeoViet 360 – Expense Anomaly Triage SOP / Quy trình phân loại giao dịch bất thường

Doc ID: anomaly_triage_sop · Category: anomaly_sop · Persona: Global Multi-Currency

## 1. Isolation Forest Signals / Tín hiệu từ Isolation Forest

- The analytics pipeline scores each expense with an Isolation Forest model; a lower score means more anomalous.
- Features: amount (base currency), category, hour of day, day of week, merchant novelty, currency, deviation from the user's 30-day median per category.
- An anomaly is a flag for review, not proof of fraud. Many anomalies are legitimate (annual fees, travel, one-off purchases).
- Mô hình chấm điểm từng khoản chi; điểm càng thấp càng bất thường, nhưng chưa phải bằng chứng gian lận.

## 2. Risk Tiers / Các mức rủi ro

| Tier | Typical criteria | Response time | Default action |
|---|---|---|---|
| LOW | Mild outlier, known merchant, daytime | Next daily digest | Log only |
| MEDIUM | Strong outlier or new merchant, normal hours | Within 24 hours | Notify user, ask to confirm |
| HIGH | High value (> 3x category median) or late-night or FX spike | Within 1 hour | Push alert, recommend review |
| CRITICAL | HIGH plus multiple signals (e.g. new foreign merchant + late night + repeated) | Immediate | Urgent alert, recommend card freeze |

- Escalate one tier when two or more independent signals co-occur.
- Mỗi mức rủi ro có thời gian phản hồi và hành động mặc định khác nhau.

## 3. Late-Night High-Value Spikes / Chi tiêu giá trị cao ban đêm

- Late-night window: 00:00–05:00 Vietnam time, or the user's local time when travelling.
- Rule: a transaction in this window above 2x the user's typical per-transaction amount is at least HIGH.
- Check: is the merchant known, is the device recognised, was the card used physically (chip/PIN) or online?
- Repeated attempts within 30 minutes, or several declined then approved charges, are CRITICAL.
- Nếu giao dịch ban đêm vượt gấp đôi mức thông thường thì tối thiểu là mức HIGH.

## 4. FX Spike Checks / Kiểm tra bất thường ngoại tệ

- Flag a charge in a currency (USD, EUR, SGD, JPY) the user has not spent in during the last 90 days.
- Compare the charged rate with the daily reference rate: deviation above 2% suggests a poor merchant conversion (dynamic currency conversion) and should be flagged.
- If the user's spending in a foreign currency rises by more than 300% week over week, check for travel evidence before alerting.
- Cross-border charges from two distant countries within 6 hours are CRITICAL (impossible travel).
- Gợi ý người dùng chọn thanh toán bằng tiền tệ của người bán để tránh phí quy đổi kép.

## 5. Human-in-the-Loop Approval / Bắt buộc người dùng phê duyệt

Mandatory rule: the AI assistant must never freeze a card or lower a budget limit on its own.

1. The assistant explains the anomaly: amount, merchant, time, tier and the signals behind it.
2. It proposes one action: freeze via `PUT /api/cards/:id/freeze`, or lower via `PUT /api/budgets/:id`, with the exact new value.
3. The user explicitly approves in the app (button or OTP for freeze); silence is never consent.
4. Only after approval is the API called; the action, approver and reason are written to the audit log.
5. If the user rejects, record the feedback as a label to reduce similar false positives.

- CRITICAL tier with no response in 15 minutes: send a second alert through SMS and email and escalate to the support team; the freeze still needs user or authorized staff approval.
- Trợ lý không bao giờ tự động khóa thẻ hoặc hạ hạn mức ngân sách khi chưa có sự đồng ý rõ ràng của người dùng.
