# Product

<!-- impeccable:product-schema 1 -->

> Nguồn: bản mô tả sản phẩm của chủ dự án (`UI_1_NEOVIET.md`, mục 1, 3 và 4) và mã nguồn trong repo.
> Dòng có nhãn **[suy ra]** là do người viết suy từ mã nguồn, chưa được chủ dự án xác nhận.

## Platform

web

## Users

- **Người dùng chính:** người Việt 22–40 tuổi, mở app trên điện thoại vài phút mỗi ngày để xem số dư, chuyển tiền và xem đã tiêu vào đâu.
- **Người dùng thứ hai:** chủ cửa hàng nhỏ, đứng ở quầy, cần tạo mã QR nhanh và biết ngay khách đã trả đủ chưa.
- **Người xem đặc biệt:** nhà tuyển dụng mở bản demo khoảng 2 phút trên laptop. Trang đầu phải tạo được niềm tin ngay.

## Product Purpose

Ứng dụng ngân hàng số bằng tiếng Việt. Thành công nghĩa là trong 3 giây người dùng thấy số dư, tìm được Chuyển tiền và Quét QR, rồi thấy giao dịch gần đây.

## Positioning

**[suy ra]** Một app gồm cả phần cá nhân (tài khoản, chuyển tiền, chi tiêu) và phần cửa hàng (thu tiền VietQR có đối soát theo mã đối chiếu và sổ cái kép).

## Operating Context

- Chạy trên trình duyệt, cài được như PWA. Dùng chủ yếu trên điện thoại.
- Hai chế độ: phiên live (có cơ sở dữ liệu) và phiên Demo (dữ liệu mẫu trong `data/*.json`, giao dịch từ 15/03/2026 đến 14/06/2026).
- Trang Thu tiền được dùng ở quầy: trạng thái phải đọc được từ xa một mét.

## Capabilities and Constraints

- JavaScript thuần, HTML tĩnh, định tuyến bằng hash. Không chuyển sang React.
- Giữ mọi route, chức năng, `aria-label`, id và thuộc tính `data-*` mà `tests/frontend/` dùng.
- Giữ nhãn "Mô phỏng" và "dữ liệu mô phỏng" ở mọi chỗ đang có.
- Trạng thái thu tiền: Chờ thanh toán, Chuyển thiếu, Đã thanh toán, Chuyển thừa, Hết hạn, Đã hủy.
- Không đổi nghiệp vụ, API, cơ sở dữ liệu hay con số.
- **Chưa quyết:** cách build Tailwind thành CSS tĩnh; cách tách phần phân tích cá nhân khỏi "Góc nhìn nhân viên".

## Brand Commitments

- Tên: NeoViet 360.
- Cảm giác cần có: đáng tin, bình tĩnh, rõ ràng, gần gũi, giống một ngân hàng mà người ta dám gửi tiền.
- Cảm giác cần tránh: game, crypto, khoa học viễn tưởng, bản demo AI.
- Ràng buộc do chủ dự án đặt: nền sáng mặc định; một màu thương hiệu thuộc họ xanh lá trầm; số tiền là nhân vật chính.

## Evidence on Hand

- Dữ liệu mẫu: `data/accounts.json`, `data/transactions.json`, `data/analytics_snapshot.json`.
- Không có lời chứng thực, số người dùng thật, giải thưởng hay đối tác được xác nhận. Không được bịa.

## Product Principles

1. Con số nào hiện ra cũng phải tính được từ dữ liệu; không có số viết cứng.
2. Việc người dùng đến để làm đứng trước, tính năng đứng sau.
3. Mô phỏng luôn được ghi rõ là mô phỏng.
4. Khách hàng không phải đọc ngôn ngữ nội bộ của đội kỹ thuật.

## Accessibility & Inclusion

- WCAG AA, dùng được bằng bàn phím, vùng bấm trên điện thoại tối thiểu 44px, không cuộn ngang ở 390px.
- Chữ thường 16px, chữ phụ tối thiểu 13px. Tôn trọng `prefers-reduced-motion`.
