# NeoViet 360 – Card Security & Freeze / Bảo mật thẻ và khóa thẻ

## 1. Card data / Dữ liệu thẻ

NeoViet 360 hỗ trợ thẻ ghi nợ, thẻ tín dụng và thẻ ảo. Hệ thống chỉ lưu 4 số cuối và thương hiệu thẻ, không lưu số thẻ đầy đủ. Không chia sẻ PIN, CVV hoặc OTP với bất kỳ ai; trợ lý AI không bao giờ hỏi các thông tin này.
Only the last 4 digits and the brand of a card are stored. Never share your PIN, CVV or OTP; the assistant never asks for them.

## 2. Freezing a card / Khóa thẻ tạm thời

- Khóa thẻ trong màn hình Thẻ, hoặc yêu cầu trợ lý AI tạo đề xuất khóa thẻ rồi bấm xác nhận. API: `PUT /api/cards/:id/freeze`, chỉ chủ thẻ dùng được.
- Khi thẻ đang khóa, mọi yêu cầu thanh toán mới bằng thẻ đó bị từ chối với lỗi "Card is frozen".
- Thẻ bị khóa không bị hủy: 4 số cuối, hạn mức và ngày hết hạn giữ nguyên. Giao dịch đã hoàn tất không bị ảnh hưởng.
- While a card is frozen, every new card payment is refused. The card is not cancelled and settled payments are not affected.

## 3. Unfreezing a card / Mở khóa thẻ và xác minh

Chủ thẻ đang đăng nhập có thể mở khóa trong màn hình Thẻ, qua cùng API `PUT /api/cards/:id/freeze` (gọi lại sẽ đổi trạng thái). Ứng dụng hiện không yêu cầu OTP hay sinh trắc học khi mở khóa. Trợ lý AI không mở khóa thẻ.
The signed-in owner unfreezes the card on the Cards screen. The app does not ask for an OTP or biometrics for this. The assistant cannot unfreeze cards.

## 4. Disputes / Tra soát, khiếu nại giao dịch thẻ

NeoViet 360 chưa có chức năng mở yêu cầu tra soát, tạm hoàn tiền hay cấp lại thẻ. Khi thấy giao dịch lạ, hãy khóa thẻ ngay rồi liên hệ ngân hàng phát hành thẻ. Quyền tra soát và thời hạn xử lý theo pháp luật được quy định tại Thông tư 18/2024/TT-NHNN.
The app has no dispute, provisional credit or card replacement feature. Freeze the card, then contact the bank that issued it.

## 5. Warning signs / Dấu hiệu cần khóa thẻ

- Nhiều giao dịch nhỏ liên tiếp trong vài phút, giao dịch giá trị cao ở nơi chưa từng dùng, hoặc giao dịch lúc nửa đêm mà bạn không thực hiện.
- Khi nghi ngờ, khóa thẻ trước rồi kiểm tra sau. Nếu mật khẩu có thể đã lộ, hãy đổi mật khẩu.
- Several small charges within minutes, a large charge at an unknown merchant, or a late-night charge you did not make: freeze first, then check.
