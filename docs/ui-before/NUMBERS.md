# Con số trước khi sửa

- Mã nguồn: `9ae01df` (origin/main). Chụp ngày 23/12/2026, Edge headless, 1440×900 và 390×844.
- Chế độ: **Demo**, không có cơ sở dữ liệu. Tài khoản `admin@neoviet360.vn`. Backend chạy cục bộ, không có `DATABASE_URL`.
- Ngày dữ liệu: `data/transactions.json` từ 15/03/2026 đến 14/06/2026; bản chụp phân tích cập nhật 2026-12-01 12:24 (`v2.0-synthetic-star-schema`).
- Ảnh `collect-fixture-*`: phản hồi API do kịch bản chụp giả lập theo đúng cấu trúc trong `tests/frontend/collect.test.js` (yêu cầu 150.000 ₫, mã NV7K2M9Q), vì trang này cần cơ sở dữ liệu. Không phải số của sản phẩm.
- Ảnh `collect-*` (không có "fixture"): gọi API bị chặn, là trạng thái lỗi thật của trang.

## Trang chủ

| Mục | Hiện trên màn hình | Nguồn |
|---|---|---|
| Số dư khả dụng / Tổng hợp | 147.730.000 ₫ | tính: tổng các tài khoản VND (45.230.000 + 100.000.000 + 2.500.000) |
| Thanh toán | 45.230.000 ₫ | tính |
| Tiết kiệm | 100.000.000 ₫ | tính |
| Đầu tư | 0 ₫ | không có tài khoản loại này trong dữ liệu |
| Chi tiêu hôm nay | -175.000 ₫ | **viết cứng**, không khớp giao dịch nào |
| Tín hiệu hôm nay | Chi tiêu thấp hơn 12% | **viết cứng** |
| Biểu đồ Thu chi 7 ngày qua | thu 15–42 triệu, chi 12–31 triệu | **viết cứng** trong `DashboardPage.js` |
| Giao dịch gần đây | 6 dòng, 5/6–9/6/2026 | tính, nhưng là 6 dòng **đầu file** (cũ hơn), không phải mới nhất (14/6/2026) |

Sáu dòng: Công ty TNHH Tech +35.000.000; Chuyển tiền tiết kiệm -15.000.000; Highlands Coffee -45.000; EVN HCMC -1.250.000; Shopee VN -650.000; Viettel Telecom -250.000.

## Số tính lại từ giao dịch mẫu (dùng trong bản đề xuất)

Chỉ tính VND, theo giờ Việt Nam. Không tính chuyển vào tiết kiệm (15.000.000 ₫ mỗi tháng 5 và 6) và 2 giao dịch USD (15,99 và 50).

| Tháng | Thu | Chi |
|---|---|---|
| 3/2026 | 0 | 13.500.000 |
| 4/2026 | 0 | 14.700.000 |
| 5/2026 | 35.000.000 | 6.500.000 |
| 6/2026 (đến 14/6) | 35.500.000 | 5.720.000 |

Tháng 6 theo loại: Di chuyển 2.150.000; Hóa đơn 1.500.000; Sức khỏe 850.000; Mua sắm 650.000; Giáo dục 350.000; Ăn uống 220.000.

## Phân tích

| Tab | Con số chính |
|---|---|
| Tổng quan & Dòng tiền | Tổng thu nhập 124,04 tỷ ₫; tổng chi tiêu 94,18 tỷ ₫; 99.201 giao dịch; dòng tiền ròng 29,85 tỷ ₫; tỷ lệ tiết kiệm 24.1%; đa tiền tệ 6.82%; 200 người dùng, 18 tháng; 55.5% vượt ngân sách |
| Danh mục so với ngân sách | Ăn uống +39.5%; Nhà ở -0.6%; Mua sắm +39.1%; Đi chợ +17.9%; Du lịch -6.7%; Giải trí +42.8%; Đầu tư -31.1%; Di chuyển +24.5% |
| Đa tiền tệ | VND 93.18% (203,34 tỷ); USD 3.62% (7,9 tỷ); EUR 1.40% (3,06 tỷ); SGD 1.06% (2,32 tỷ); JPY 0.74% (1,6 tỷ) |
| Dự báo & Bất thường | Ridge: MAE 5,7 tr ₫, RMSE 10,6 tr ₫, MAPE 17.94%, R² 0.637; 1.438 giao dịch bị gắn cờ, 548 rủi ro cao; precision 73.3%, recall 82.6%, F1 77.7%, precision@50 100.0% |
| Phân khúc & Retention | 58 / 57 / 48 / 37 người dùng (29.0 / 28.5 / 24.0 / 18.5%); silhouette 0.474 |
| Data Engineering & Quality | 11/11 PASS; 99.201 dòng; 547 ngày |
| Thị trường & AI Coach | Tổng tài sản ròng **147.733.651 ₫** (cộng thẳng 2.450,50 USD và 1.200 EUR như thể là VND); BTC $67.420,5; ETH $3.540,2; SOL $145,8 |

## Các trang khác

| Trang | Con số chính |
|---|---|
| Tài khoản | 45.230.000 ₫ |
| Chuyển tiền | Nguồn: 45.230.000 / 100.000.000 / 2.500.000 ₫ |
| Đầu tư | 452.150.000 ₫; +12.4%; VCB 92.500; FPT 115.000; HPG 28.400; VHM 42.100 |
| Khoản vay | 9.9%/năm |
| Tiết kiệm | 4.5 / 5.0 / 6.0 / 7.0%/năm cho 1 / 3 / 6 / 12 tháng |
| Ngân sách (`spending`) | 14.500.000 / 20.000.000 ₫, 73%; Ăn uống 6,5/8 tr (81%); Mua sắm 4,2/5 tr (84%); Di chuyển 1,8/3 tr (60%); Hóa đơn 2/2 tr (100%) |
| Ngoại tệ | USD 25.445; EUR 27.701; JPY 162; GBP 32.154; SGD 18.832 |
| Tiền mã hóa | BTC 67.420,5; ETH 3.540,2; SOL 145,8; BNB 590,15 |
| Thanh toán định kỳ | EVN HCMC 1.250.000 ₫, ngày tới 1/7/2026 |
| Ưu đãi | **NaN** điểm; lên hạng Platinum **NaN** pts (lỗi có sẵn); trang Cá nhân hiện 0 điểm |
| Carbon | 0.0 kg CO₂e |
| AI Coach (cửa sổ) | Tháng này 0 ₫, trung bình ngày 0 ₫ (dữ liệu mẫu cũ hơn 30 ngày) |
