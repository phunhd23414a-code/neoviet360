# NeoViet 360 – Card Security & Freeze SOP / Bảo mật thẻ và quy trình khóa thẻ

Doc ID: card_security_and_freeze_sop · Category: card_rules · Persona: Global Multi-Currency

## 1. Card Types & Baseline Security / Các loại thẻ và bảo mật cơ bản

- Debit card: linked to a checking account; PIN + chip; contactless limit 1,000,000 VND per tap.
- Credit card: revolving limit; 3-D Secure mandatory for online payments; statement on the 1st of each month.
- Virtual card: instant issue, single-use or merchant-locked, ideal for online and foreign merchants; can be deleted at any time.
- Thẻ ghi nợ, thẻ tín dụng và thẻ ảo đều bắt buộc xác thực 3-D Secure cho giao dịch trực tuyến.

Baseline rules / Quy tắc chung:
- Never share PIN, CVV or OTP. NeoViet staff and the AI assistant never ask for them.
- Enable push alerts for every card transaction.
- Overseas and online usage can be toggled per card in the app.
- Không bao giờ chia sẻ PIN, CVV hoặc OTP.

## 2. Instant Temporary Freeze / Khóa thẻ tạm thời ngay lập tức

Endpoint: `PUT /api/cards/:id/freeze` (authenticated, owner only).

- Effect: all new authorizations (POS, ATM, online, contactless) are declined within seconds.
- Not affected: recurring pre-authorized subscriptions already settled, refunds, and incoming credits.
- A frozen card keeps its number, limit and expiry; it is not cancelled.
- Every freeze is written to the audit log with timestamp, actor, reason and source (user or AI-approved).
- The AI assistant may only recommend a freeze; the user must approve it (see anomaly triage SOP, Human-in-the-Loop).

Khóa tạm thời có hiệu lực trong vài giây, không hủy thẻ và có thể mở lại.

## 3. Unfreeze Verification / Xác minh khi mở khóa thẻ

Unfreezing requires identity re-verification:
1. User signs in and confirms via OTP or biometric.
2. System shows the last 5 declined or suspicious transactions for review.
3. User explicitly confirms "I recognise all recent activity" or files a dispute.
4. If a fraud dispute is open on the card, unfreeze is blocked and the card is replaced instead.
5. After 3 failed verification attempts, unfreeze is locked for 30 minutes and support is notified.

Mở khóa yêu cầu OTP hoặc sinh trắc học, và người dùng phải rà soát các giao dịch gần nhất.

## 4. Disputed Charge Workflow (24/7) / Quy trình khiếu nại giao dịch 24/7

1. Report: via app, hotline or chat at any time, 24/7.
2. Immediate action: freeze the card first if the charge looks fraudulent.
3. Case opened: a ticket ID is issued within 15 minutes; the user gives merchant, date, amount and reason.
4. Provisional credit: for confirmed card-not-present fraud under 20,000,000 VND, provisional credit within 2 business days.
5. Investigation: 10 business days domestic, up to 45 days for international merchants.
6. Resolution: charge reversed, or user notified with evidence; replacement card issued free if compromised.

Khiếu nại trong vòng 60 ngày kể từ ngày sao kê để được bảo vệ đầy đủ.

## 5. Escalation & Red Flags / Cảnh báo và leo thang

- Red flags: multiple small online charges in minutes, first-time foreign merchant with a high value, ATM withdrawals in two countries within hours.
- On a red flag, notify the user immediately and recommend a freeze; do not freeze without approval unless the user triggered it.
- Lost or stolen card: freeze, then request a replacement; the old card number is permanently retired.
- Phishing reports go to the security team; the user should change their password and revoke active sessions.
