# NeoViet 360 – Budgets & Cashflow / Hạn mức ngân sách và dòng tiền

## 1. Category budgets / Ngân sách theo danh mục

Người dùng tự đặt hạn mức VND cho từng danh mục chi tiêu, có ngày bắt đầu và ngày kết thúc. Tỷ lệ sử dụng = số đã chi ÷ hạn mức × 100%. Ngân sách chỉ để theo dõi: vượt hạn mức không làm giao dịch bị chặn.
Users set a VND limit per category with a start and an end date. Budgets are for tracking only: going over a limit does not block a payment.

## 2. Alerts / Cảnh báo vượt hạn mức ngân sách

- Ứng dụng tạo một thông báo khi một giao dịch chuyển tiền làm tổng chi của danh mục vượt 100% hạn mức. Không có thông báo qua SMS hay email.
- Nhãn NEAR_LIMIT và OVER_BUDGET chỉ xuất hiện trên trang phân tích dữ liệu mô phỏng: OVER_BUDGET khi tổng chi cao hơn ngân sách trên 10%, NEAR_LIMIT khi nằm trong khoảng từ thấp hơn 5% đến cao hơn 10%, còn lại là ON_TRACK.
- A notification is created when a transfer takes a category above 100% of its limit. NEAR_LIMIT and OVER_BUDGET are labels of the simulated analytics page only.

## 3. Changing a limit / Quy tắc điều chỉnh hạn mức ngân sách

- Người dùng đổi hạn mức qua `PUT /api/budgets/:id`, chỉ chủ ngân sách dùng được.
- Trợ lý AI chỉ có thể đề xuất hạ hạn mức của một ngân sách đang có, xuống một số lớn hơn 0 và thấp hơn mức hiện tại. Hạn mức chỉ đổi sau khi người dùng bấm xác nhận.
- Ứng dụng không tự động tăng hay giảm hạn mức.
- The assistant can only propose a lower limit for an existing budget, and nothing changes until the user confirms.

## 4. General advice / Gợi ý quản lý dòng tiền

- Một cách chia thu nhập hay dùng là 50/30/20: 50% nhu cầu thiết yếu, 30% mong muốn, 20% tiết kiệm.
- Nên giữ quỹ dự phòng bằng 3 đến 6 tháng chi tiêu thiết yếu trước khi đầu tư.
- Khi chi vượt thu, ưu tiên khoản thiết yếu và hoãn mua sắm không cần thiết.
- Đây là thông tin tham khảo chung, không phải tư vấn đầu tư. General information, not investment advice.
