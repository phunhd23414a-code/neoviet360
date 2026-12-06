# NeoViet 360 – FX Fees, Spreads & Transfer Limits / Phí ngoại tệ, chênh lệch tỷ giá & hạn mức chuyển tiền

Doc ID: fx_fees_and_transfers · Category: fx_policy · Persona: Global Multi-Currency

## 1. Supported Banks & Currencies / Ngân hàng và tiền tệ được hỗ trợ

NeoViet 360 aggregates accounts from three bank groups in one dashboard.
NeoViet 360 tổng hợp tài khoản của ba nhóm ngân hàng trong một bảng điều khiển.

- NeoViet VN (Vietnam): primary currency VND; also holds USD.
- GlobalBank US/EU: USD and EUR accounts.
- AsiaLink SG/JP: SGD and JPY accounts.

Supported currencies / Tiền tệ: VND, USD, EUR, SGD, JPY. All reports are normalized to a base currency (default VND) using the daily reference rate.
Mọi báo cáo được quy đổi về tiền tệ gốc (mặc định VND) theo tỷ giá tham chiếu hằng ngày.

## 2. Transfer Fees / Phí chuyển tiền

| Route | Fee | Minimum | Maximum |
|---|---|---|---|
| NeoViet VN → NeoViet VN (VND) | Free | – | – |
| NeoViet VN → other bank in VN (VND) | 0.02% | 3,000 VND | 20,000 VND |
| NeoViet VN ↔ GlobalBank US/EU | 0.35% | 5 USD eq. | 40 USD eq. |
| NeoViet VN ↔ AsiaLink SG/JP | 0.30% | 5 USD eq. | 35 USD eq. |
| GlobalBank ↔ AsiaLink | 0.40% | 6 USD eq. | 45 USD eq. |
| Same-bank same-currency transfer | Free | – | – |

Fees are charged in the source currency and shown before confirmation.
Phí được thu bằng tiền tệ nguồn và hiển thị trước khi xác nhận.

## 3. FX Spread & Conversion / Chênh lệch tỷ giá và quy đổi

- Spread over mid-market rate: USD/VND 0.30%, EUR/VND 0.45%, SGD/VND 0.45%, JPY/VND 0.55%.
- Cross pairs (e.g. EUR/JPY, SGD/USD): 0.35%–0.60% depending on liquidity.
- Rates are refreshed every 60 seconds and locked for 30 seconds once the user presses Confirm.
- Weekend and holiday rates carry an extra 0.15% spread buffer.
- Effective cost = transfer fee + (spread × amount). The assistant should always quote both parts.

Chênh lệch tỷ giá so với tỷ giá trung bình thị trường; tỷ giá cập nhật mỗi 60 giây và được giữ trong 30 giây sau khi xác nhận.

## 4. Daily Limits per Currency / Hạn mức giao dịch mỗi ngày

| Currency | Per transaction | Per day (standard) | Per day (verified+) |
|---|---|---|---|
| VND | 500,000,000 | 1,000,000,000 | 3,000,000,000 |
| USD | 20,000 | 40,000 | 120,000 |
| EUR | 18,000 | 36,000 | 110,000 |
| SGD | 25,000 | 50,000 | 150,000 |
| JPY | 3,000,000 | 6,000,000 | 18,000,000 |

- Limits are counted per currency across all three bank groups, reset at 00:00 Vietnam time (UTC+7).
- Transfers above 50% of the daily limit require OTP plus biometric confirmation.
- Hạn mức tính theo từng loại tiền trên toàn bộ ngân hàng liên kết, đặt lại lúc 00:00 giờ Việt Nam.

## 5. Advisory Rules for the Assistant / Quy tắc tư vấn

- Recommend the cheapest route: prefer same-currency routes, then the lower-spread corridor.
- Warn when a transfer would exceed 80% of today's remaining limit.
- If the FX rate moved more than 1% in 24 hours, suggest waiting or splitting the transfer, never guaranteeing future rates.
- Never execute a transfer; the assistant only explains fees and limits. Transfers require explicit user confirmation in the app.
- Trợ lý chỉ giải thích phí và hạn mức, không tự thực hiện giao dịch.
