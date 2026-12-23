# Con số sau khi sửa

So với `docs/ui-before/NUMBERS.md`. Đo ngày 23/12/2026 trên trang đã hiện ra trong Edge, chế độ **Demo**, dữ liệu mẫu trong `data/` như lúc đó.

## Không đổi

- Số dư: 147.730.000 ₫, gồm 45.230.000 + 100.000.000 + 2.500.000.
- Thu và chi từng tháng, chi tháng 6 theo từng loại: đúng bảng "Số tính lại từ giao dịch mẫu".
- Góc nhìn nhân viên: mọi con số trong bảng "Phân tích" cũ đều còn nguyên giá trị (tổng quan, danh mục so với ngân sách, đa tiền tệ, dự báo, bất thường, phân khúc, chất lượng dữ liệu). Chỉ cách viết đổi sang kiểu Việt Nam, ví dụ 24.1% thành 24,1%, 1.40% thành 1,4%.
- Đầu tư 452.150.000 ₫ và giá VCB, FPT, HPG, VHM; lãi vay 9,9%/năm; lãi tiết kiệm 4,5 / 5,0 / 6,0 / 7,0%/năm; tỷ giá; giá tiền mã hóa; khoản định kỳ EVN HCMC 1.250.000 ₫, lần tới 1/7/2026.

## Đã đổi

| Trang | Trước | Sau | Lý do |
|---|---|---|---|
| Trang chủ | Chi tiêu hôm nay -175.000 ₫ | bỏ | Viết cứng, không khớp giao dịch nào |
| Trang chủ | "Chi tiêu thấp hơn 12%" | bỏ | Viết cứng |
| Trang chủ | Đầu tư 0 ₫ | bỏ | Không có tài khoản loại này |
| Trang chủ | Biểu đồ 7 ngày 15–42 triệu | bỏ, xem thu chi theo tháng ở Phân tích | Viết cứng |
| Trang chủ | 6 giao dịch đầu file (5/6–9/6) | Các giao dịch mới nhất (đến 14/6) | Danh sách "gần đây" phải mới nhất trước |
| Trang chủ, Tài khoản | không thấy ngoại tệ trong tổng | Ghi riêng 2.450,50 US$ và 1.200,00 € | Không cộng ngoại tệ vào tiền đồng |
| Phân tích | Tài sản ròng 147.733.651 ₫ | 147.730.000 ₫, ngoại tệ ghi riêng | Số cũ cộng thẳng USD và EUR như tiền đồng |
| Phân tích | Mở ra là báo cáo toàn hệ thống | Mở ra là chi tiêu của khách: 5.720.000 ₫ tháng 6/2026 | Báo cáo toàn hệ thống nằm ở Góc nhìn nhân viên |
| AI Coach | Tháng này 0 ₫ | Tháng mới nhất có dữ liệu, 6/2026 | Dữ liệu mẫu cũ hơn 30 ngày |
| Ngân sách | 14.500.000 / 20.000.000 ₫ (73%), số tiêu viết cứng | 4.520.000 / 18.000.000 ₫ (25%), hạn mức 8 / 5 / 3 / 2 triệu; cả tháng 5.720.000 ₫ | Hạn mức lấy từ `data/budgets.json` (Demo) hoặc `/api/budgets` (live), tổng bằng tổng các mục, số tiêu lấy từ giao dịch |
| Tiết kiệm | Chỉ mục tiêu lưu trên trình duyệt | Thêm mục tiêu của tài khoản từ `/api/savings`: 55 / 500 triệu, 20 / 80 triệu, 25 / 120 triệu | Trang cũ không đọc máy chủ |
| Đầu tư | +12.4% | +152.150.000 ₫ (+50,7%) từ T1 đến T6 | Tính từ chính chuỗi giá trị trên biểu đồ |
| Điểm thưởng | NaN điểm, còn NaN | 12.450 điểm, còn 2.550 để lên Bạch kim | Lỗi đọc dữ liệu |
| Cá nhân | 0 điểm | 12.450 điểm | Cùng nguồn với trang Điểm thưởng |
| Carbon | 0.0 kg CO₂e | 697,5 kg CO₂e tháng 6/2026 (ước tính) | Tính cho tháng mới nhất có dữ liệu, có ghi hệ số |
| Chia tiền nhóm | Mỗi phần làm tròn riêng, tổng có thể lệch | Người trả chịu phần lẻ, tổng luôn bằng hóa đơn | Ví dụ 100.000 ₫ chia 3: 33.334 + 33.333 + 33.333 |
| Báo cáo thuế (CSV) | 15,99 và 50 USD nằm trong cột tiền đồng; tiền gửi tiết kiệm tính là chi tiêu | Có cột loại tiền và số tiền gốc; các khoản này không vào cột VND | Cùng quy tắc với các trang khác |

## Dữ liệu dùng để đo

Các file `data/budgets.json`, `user.json`, `savings-goals.json`, `recurring-payments.json` lấy từ nhánh `fix/audit-api` (chưa gộp vào nhánh giao diện lúc đo). Với file cũ trong nhánh giao diện, trang Ngân sách hiện 870.000 / 10.000.000 ₫.

Lịch sử điểm mẫu lấy từ `data/rewards.json`: 650 + 1.250 + 10.550 = 12.450 điểm, khớp tổng. Bản cũ là 5 dòng viết cứng, cộng lại không khớp.
