# NeoViet 360 – Expense Anomaly Triage / Xử lý cảnh báo giao dịch bất thường

## 1. Where alerts come from / Nguồn cảnh báo Isolation Forest

Cảnh báo được tính bằng mô hình Isolation Forest trên bộ dữ liệu mô phỏng 200 người dùng giả lập, không phải trên giao dịch thật của người đang đăng nhập. Mô hình xét số tiền so với lịch sử của người dùng trong cùng danh mục, giờ giao dịch, tần suất và loại tiền. Cảnh báo là dấu hiệu cần xem lại, không phải bằng chứng gian lận.
Alerts come from an Isolation Forest model on a simulated dataset of 200 synthetic users, not on the signed-in user's transactions. An alert is a reason to look, not proof of fraud.

## 2. Severity / Mức độ rủi ro

- Điểm rủi ro từ 0 đến 100, càng cao càng bất thường. Mức HIGH từ 82 điểm trở lên, dưới đó là MEDIUM.
- Mô hình đánh dấu khoảng 1,5% số giao dịch chi tiêu.
- Risk score 0 to 100; HIGH from 82, otherwise MEDIUM. About 1.5% of expenses are flagged.

## 3. Reasons shown / Lý do cảnh báo

- Số tiền cao bất thường so với lịch sử cá nhân (Z-score từ 2,5; từ 4 là vượt trội).
- Giao dịch lúc nửa đêm, từ 01:00 đến 04:59 giờ địa phương.
- Giao dịch ngoại tệ giá trị cao, từ 8 triệu đồng, hoặc loại tiền người dùng ít dùng.
- Khi không có lý do nào ở trên: tổ hợp giờ giao dịch, tần suất và giá trị lệch chuẩn.
- Unusual amount for this user, late-night activity (local time), a high-value foreign currency charge, or an unusual combination of these.

## 4. How to review / Các bước kiểm tra

1. Xem số tiền, danh mục, thời điểm và lý do cảnh báo.
2. So với chi tiêu thường ngày của cùng người dùng và danh mục.
3. Nếu có lời giải thích hợp lý (phí hằng năm, chuyến đi, mua sắm một lần), đánh dấu an toàn.
4. Nếu không giải thích được, đề xuất khóa thẻ hoặc gửi lời nhắc.

## 5. Human confirmation / Bắt buộc con người xác nhận (HITL) trước khi khóa thẻ

- Trợ lý AI không bao giờ tự khóa thẻ hay tự hạ hạn mức ngân sách. Trợ lý tạo đề xuất, người dùng bấm xác nhận hoặc từ chối.
- Chỉ đề xuất được thẻ và ngân sách của chính người dùng. Đề xuất hết hạn sau 5 phút; im lặng không phải là đồng ý.
- Nếu khi xác nhận không còn thẻ hoặc ngân sách đó, hệ thống báo thất bại và không thay đổi gì.
- The assistant only proposes. A proposal covers the user's own cards and budgets, expires after 5 minutes, and runs only after the user confirms.
