# NeoViet 360 — Hướng Dẫn Deploy Vercel & Tự Động Giữ Supabase Không Bị Pause

## 1. Mô Hình Triển Khai

Frontend và Backend Express chạy chung trong **một Vercel project** từ thư mục gốc repository:
- Frontend SPA: `index.html`, `pages/*`, `utils/*`
- Backend Serverless: `api/index.js` → `neoviet360-backend/src/app.js`
- Analytics Serving Artifact: `data/analytics_snapshot.json` (từ pipeline Python DE/ML)

---

## 2. Cơ Chế 3 Lớp Giúp Web "Bấm Link Ăn Ngay" Cho CV

Supabase gói Free sẽ tự động **pause project sau ~7 ngày không có truy vấn**. NeoViet 360 đã được nâng cấp với 3 lớp bảo vệ:

1. **Tự động ping giữ Supabase luôn thức (GitHub Actions)**:
   - Workflow [.github/workflows/keep-alive-supabase.yml](.github/workflows/keep-alive-supabase.yml) chạy định kỳ **mỗi 3 ngày** (`0 8 */3 * *`), gọi `GET https://neoviet360.vercel.app/api/health` (có truy vấn thật tới DB). Nếu DB chưa sẵn sàng, workflow gọi `POST /api/system/wake`, kiểm tra lại trong khoảng 8 phút và báo lỗi (đỏ) nếu vẫn chưa kết nối được.
2. **Tự động đánh thức Supabase (Tùy chọn — Supabase Management API)**:
   - Nếu muốn hệ thống **tự động Resume Supabase** ngay cả khi nó lỡ bị pause, thêm 2 biến sau vào cả **Vercel Environment Variables** và **GitHub Repository Secrets**:
     - `SUPABASE_PROJECT_REF`: mã project ref trên URL Supabase (ví dụ `abcdefghijklmnop`)
     - `SUPABASE_ACCESS_TOKEN`: Personal Access Token tạo tại [Supabase Account Tokens](https://supabase.com/dashboard/account/tokens)
   - Khi có 2 biến này, cả `/api/system/wake` và GitHub Actions sẽ tự động gọi `POST https://api.supabase.com/v1/projects/{ref}/restore`.
3. **Zero-Downtime Demo Fallback (Không bao giờ treo 504 hay hiện popup lỗi)**:
   - Backend giới hạn timeout kiểm tra DB trong **8 giây**; nếu Supabase đang ngủ hoặc đang khởi động lại (~60s), hệ thống lập tức trả chế độ **Demo Mode** mượt mà và kích hoạt đánh thức nền.
   - Trang đăng nhập có sẵn nút **"Vào nhanh chế độ Demo"** giúp nhà tuyển dụng mở link là trải nghiệm được ngay toàn bộ app và **Executive BI / DA / DE Hub**.

---

## 3. Environment Variables Trên Vercel Dashboard

Bắt buộc cho chế độ Live DB:
- `DATABASE_URL`: Supabase **Transaction pooler** URI (port `6543`, có `pgbouncer=true`)
- `DIRECT_URL`: Supabase **Session pooler** URI (port `5432`)
- `JWT_SECRET`: chuỗi bí mật ký JWT (tối thiểu 32 ký tự)
- `JWT_EXPIRES_IN`: `2h` (thời hạn access token, mặc định `2h`)
- `PAYMENTS_ENCRYPTION_KEY`: chuỗi bí mật độc lập (tối thiểu 32 ký tự, khác `JWT_SECRET`) dùng mã hóa AES-256-GCM cho webhook secret SePay của tính năng Thu tiền VietQR
- `FRONTEND_ORIGIN`: `https://neoviet360.vercel.app`
- `NODE_ENV`: `production`

Tùy chọn (khuyên dùng):
- `SUPABASE_PROJECT_REF`: Project Ref của Supabase (để tự đánh thức)
- `SUPABASE_ACCESS_TOKEN`: Personal Access Token của Supabase (để tự đánh thức)
- `GEMINI_API_KEY`: API key Google Gemini cho AI Chatbot (nếu không cấu hình, chatbot tự dùng bộ tư vấn tài chính nội bộ thông minh)

---

## 4. Deploy & Kiểm Tra Sau Deploy

**Thứ tự deploy bắt buộc khi có thay đổi schema / migration:**
1. Đảm bảo đã cấu hình đầy đủ biến môi trường trên Vercel Dashboard (bao gồm `PAYMENTS_ENCRYPTION_KEY` độc lập >= 32 ký tự và `JWT_EXPIRES_IN=2h`).
2. **Áp dụng migration cơ sở dữ liệu TRƯỚC khi push/deploy code thay đổi schema** (tránh lỗi runtime do code mới truy vấn bảng/cột chưa tồn tại):
   ```bash
   npm run db:deploy
   ```
   (hoặc chỉ áp dụng migration không chạy seed: `npx prisma migrate deploy --schema=neoviet360-backend/prisma/schema.prisma`)
3. Sau khi migration áp dụng thành công, push lên nhánh `main` của GitHub để Vercel tự động build (`npm run build`) và deploy.

Kiểm tra nhanh sau deploy:
1. **System Health & DB Status**: `https://neoviet360.vercel.app/api/health`
2. **Analytics BI Summary**: `https://neoviet360.vercel.app/api/analytics/summary`
3. **Trang đăng nhập & Demo 1-click**: `https://neoviet360.vercel.app/#/login`
   - Tài khoản Demo: `demo@neoviet360.vn` / `demo123` (admin được cấu hình qua `ADMIN_EMAIL` / `ADMIN_PASSWORD`)
   - Hoặc bấm thẳng nút **"Vào nhanh chế độ Demo"**

## 5. Kích Hoạt GitHub Actions Keep-Alive

1. Push code lên GitHub (`git push origin main`).
2. Vào tab **Actions** trên GitHub repo → chọn workflow **Keep Supabase Alive** → bấm **Run workflow** để test ngay lần đầu.
3. (Tùy chọn) Vào **Settings → Secrets and variables → Actions** thêm `SUPABASE_PROJECT_REF` và `SUPABASE_ACCESS_TOKEN` để bật tính năng tự động Restore nếu dự án từng bị pause.
