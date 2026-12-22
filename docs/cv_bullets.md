# CV Bullet Pack — NeoViet360 payments platform (2026-12)

Every figure below comes from a command run on `main` at `191a20d` (platform tests) or `431199d` (full suite after N6) on 2026-12-22, or from code and
migrations committed at that commit. Each one is listed in the source table. Nothing is extrapolated, and
there are no latency, throughput or volume claims, because none were measured. The design behind the
bullets is in [`PLATFORM.md`](PLATFORM.md).

| Source | What it proves |
|---|---|
| `npm test` on `431199d` (2026-12-22): `tests 406`, `suites 60`, `pass 406`, `fail 0` | Full Node suite is green |
| `node --test <file>` per file added by N1–N5, on `191a20d`: `cards/card-auth` 131, `payments/outcome-batching-pg` 17, `webhooks-ssrf-budget` 13, `outbox-pg` 12, `aml-link` 11, `dispatch-fairness-pg` 11, `merchant-webhooks` 9, `intent-expiry-pg` 7, `cards/card-recovery-dispatch` 4, `outbox-dispatch-route` 3 (total **218**) | Test coverage of the platform work |
| `cd iso8583-sim; go test ./...` with Go 1.27.5 on `191a20d`: `ok` for 4 packages; `go test -v`: 40 top-level tests, 54 with subtests, 0 `FAIL` | The Go simulator's suite is green |
| `neoviet360-backend/prisma/migrations/20261222000000_*` … `20261222050000_*` | 6 additive, idempotent migrations (outbox, webhooks, card authorizations, recovery lease, dispatch state, terminal/merchant ids) |
| `neoviet360-backend/src/outbox/outbox.js` (`DEFAULTS`), `dispatcher.js` (`BATCH_SIZES`, `runDispatch`), `cards/cardAuth.service.js` (`TIMING_DEFAULTS`) | 12-attempt dead letter, 1 min → 6 h backoff, 20 s dispatch budget, 22 s card deadline |
| `GET https://neoviet360-iso8583-sim.onrender.com/health` → `{"status":"ok"}` (2026-12-22) | The simulator is deployed |

> **Honesty guardrails for interviews**
> - All traffic is **demo/synthetic**. No real merchant has received a webhook in production, and the AML
>   link has not processed real customer volume.
> - The ISO 8583 service is **a simulator, not a card network**: in-memory issuer, four public test cards, no
>   scheme, no acquirer, no PCI scope. **No real card has been authorized.** Its routes are unauthenticated
>   (demo only).
> - Everything runs on **free tiers** (Vercel Hobby, Supabase free, Render free with cold starts). There is no
>   SLA and no load test.
> - The database tests run on **PGlite** (in-process Postgres with the real migrations). The card
>   claim/approval race has not been tested with two real PostgreSQL sessions, and recovery has not been
>   tested end to end against the real Go simulator ([PLATFORM.md §10](PLATFORM.md#10-known-limits)).
> - Observability (N6) is merged: redacted logs, trace context and a protected metrics endpoint. No trace
>   collector is connected in production, so do not claim dashboards or production traces.
> - Code was written with an AI pair (Claude) and reviewed by a second model in up to 3 rounds per PR. Be
>   ready to explain every design choice yourself.

---

## 1. Backend / Platform Engineer

### English
- Added a transactional outbox to a Node/Express + Prisma banking backend on Supabase PostgreSQL. Side
  effects are written in the same transaction as the ledger posting, so a posting is never blocked or rolled
  back by a downstream service. Delivery is at least once, with `FOR UPDATE SKIP LOCKED` leases guarded by a
  lease token, exponential backoff with jitter (1 min → 6 h), a dead letter after **12** attempts, and replay.
- Built a serverless dispatcher that fits in Vercel's 30 s limit (**20 s** budget). It runs a card recovery
  sweep, then an intent-expiry sweep, then up to 3 delivery rounds with a fair time share per topic and a
  topic rotation kept in the database, so a slow integration cannot starve another. A GitHub Actions schedule
  triggers it every 10 minutes.
- Connected the platform to a separate multi-tenant AML monitoring service. Each event gets a deterministic
  UUIDv5 `Idempotency-Key`, so every resend is an exact replay. A 200 only counts with a valid ingest
  acknowledgement. Each bank receipt gets its own payer id so it does not create a false fan-in hub, and
  simulator receipts are excluded.
- Wrote **6** additive, idempotent migrations with RLS on and no policies. The full suite is **406** Node
  tests (0 failures), **218** of them for this work, with the database tests on PGlite using the real
  migrations.

### Tiếng Việt
- Bổ sung transactional outbox cho backend ngân hàng Node/Express + Prisma trên Supabase PostgreSQL. Tác vụ
  phụ được ghi cùng transaction với bút toán sổ cái, nên bút toán không bao giờ bị dịch vụ bên ngoài chặn hay
  rollback. Giao nhận ít nhất một lần, lease bằng `FOR UPDATE SKIP LOCKED` có lease token, backoff lũy thừa
  có jitter (1 phút → 6 giờ), chuyển dead letter sau **12** lần thử, có replay.
- Xây dựng dispatcher serverless gói trong giới hạn 30 giây của Vercel (ngân sách **20 giây**). Mỗi lần chạy:
  quét khôi phục giao dịch thẻ, quét hết hạn payment intent, rồi tối đa 3 vòng giao nhận, chia thời gian công
  bằng theo topic và xoay vòng topic lưu trong CSDL, để một tích hợp chậm không chiếm hết thời gian của tích
  hợp khác. GitHub Actions gọi dispatcher 10 phút một lần.
- Nối nền tảng với dịch vụ giám sát AML đa tenant (repo riêng). Mỗi sự kiện có `Idempotency-Key` UUIDv5 tất
  định nên gửi lại là replay chính xác. HTTP 200 chỉ được tính khi có xác nhận ingest hợp lệ. Mỗi khoản nhận
  qua ngân hàng có mã người trả riêng để không tạo "hub" fan-in giả, và giao dịch từ bộ mô phỏng bị loại.
- Viết **6** migration bổ sung, chạy lại an toàn, bật RLS không policy. Toàn bộ bộ kiểm thử có **406** test
  Node (0 lỗi), trong đó **218** test cho phần này; test CSDL chạy trên PGlite với migration thật.

## 2. Payments Engineer

### English
- Built an ISO 8583 card-network simulator in Go, standard library only: an ASCII codec (MTI, primary and
  secondary bitmaps, LLVAR fields, fuzz-tested `Unpack`), an in-memory issuer (approve, decline codes,
  holds, idempotent RRNs, reversals with tombstones), TCP framing and an HTTP gateway. It is deployed on
  Render. **40** top-level Go tests (54 with subtests) pass.
- Implemented card authorization through that simulator. A write-ahead `PENDING` row claims the
  Idempotency-Key, the account is debited only on `00` (in one transaction with the `Transaction` row),
  unknown outcomes trigger a reversal with bounded retries, and one **22 s** request deadline bounds every
  network and DB call.
- Designed recovery without the PAN. A leased sweep asks the network `/status` by RRN + STAN and reconciles,
  sends a PAN-less reversal, or leaves the row for manual review. It never auto-corrects a local debit that
  has no network hold.
- Shipped signed merchant webhooks (`payment_intent.paid/overpaid/expired`) with a delivery log and a replay
  API, plus a scheduled expiry sweep that expires intents and enqueues their events in one transaction.

### Tiếng Việt
- Xây dựng bộ mô phỏng mạng thẻ ISO 8583 bằng Go, chỉ dùng thư viện chuẩn: codec ASCII (MTI, bitmap chính và
  phụ, trường LLVAR, `Unpack` có fuzz test), issuer trong bộ nhớ (duyệt, mã từ chối, giữ tiền, RRN
  idempotent, hoàn giao dịch có tombstone), khung TCP và HTTP gateway. Đã triển khai trên Render; **40** test
  Go cấp cao nhất (54 tính cả subtest) đều đạt.
- Triển khai cấp phép thanh toán thẻ qua bộ mô phỏng: ghi trước dòng `PENDING` để giữ Idempotency-Key, chỉ trừ
  tiền khi nhận mã `00` (cùng transaction với bản ghi `Transaction`), gửi lệnh hoàn (reversal) có giới hạn số
  lần thử khi không rõ kết quả, và một deadline **22 giây** cho mọi lệnh gọi mạng và CSDL.
- Thiết kế cơ chế khôi phục không cần PAN: tiến trình quét có lease hỏi `/status` theo RRN + STAN rồi đối soát,
  gửi reversal không kèm PAN, hoặc để lại cho đối soát thủ công. Không bao giờ tự sửa một khoản trừ tiền cục
  bộ khi mạng không giữ tiền tương ứng.
- Phát hành webhook có chữ ký cho merchant (`payment_intent.paid/overpaid/expired`) kèm nhật ký giao nhận và
  API gửi lại, cùng tiến trình quét hết hạn theo lịch, cập nhật intent và xếp hàng sự kiện trong một
  transaction.

## 3. Security

### English
- Signed webhooks with HMAC-SHA256 over `"<t>.<raw body>"` and a 5-minute replay window, and documented a
  constant-time verification snippet for merchants. Signing secrets are shown once and stored AES-GCM
  encrypted.
- Blocked SSRF at connect time. A custom DNS `lookup` refuses a host if any resolved address is private,
  loopback, link-local, metadata or reserved, including IPv4 embedded in IPv6 (mapped, NAT64, 6to4). The
  socket only connects to checked addresses, redirects are never followed, and the target must be HTTPS on
  port 443.
- Kept card data out of storage and logs. The PAN exists only in the request and the network call, logs carry
  first 6 + last 4, only the last 4 is stored, the idempotency key is stored as a SHA-256, and descriptions or
  keys holding 12+ digit runs are refused. A DB CHECK blocks PAN-like digits in the error column.
- Made internal routes fail closed: the dispatch and recovery endpoints need a Bearer secret of at least 16
  characters (compared in constant time) and answer 503 when it is not configured.

### Tiếng Việt
- Ký webhook bằng HMAC-SHA256 trên `"<t>.<raw body>"` với cửa sổ chống replay 5 phút, và viết đoạn mã xác minh
  so sánh thời gian hằng cho merchant. Secret ký chỉ hiển thị một lần và được lưu mã hóa AES-GCM.
- Chặn SSRF ngay lúc kết nối: hàm DNS `lookup` riêng từ chối host nếu bất kỳ địa chỉ phân giải nào là địa chỉ
  nội bộ, loopback, link-local, metadata hay dành riêng, kể cả IPv4 nhúng trong IPv6 (mapped, NAT64, 6to4).
  Socket chỉ kết nối tới địa chỉ đã kiểm tra, không theo redirect, và đích phải là HTTPS cổng 443.
- Không để dữ liệu thẻ lọt vào lưu trữ hay log: PAN chỉ có trong request và lệnh gọi mạng, log chỉ ghi 6 số
  đầu + 4 số cuối, chỉ lưu 4 số cuối, Idempotency-Key lưu dạng SHA-256, và mô tả hay key chứa chuỗi từ 12 chữ
  số trở lên bị từ chối. Ràng buộc CHECK trong CSDL chặn chuỗi số giống PAN ở cột lỗi.
- Các route nội bộ đều fail-closed: endpoint dispatch và khôi phục cần Bearer secret dài ít nhất 16 ký tự (so
  sánh thời gian hằng) và trả 503 khi chưa cấu hình.

## 4. Test counts

- Node: **406** tests in **60** suites, **406** pass, **0** fail (`npm test`, `main` at `431199d`,
  2026-12-22). **218** of them are in the 10 test files added by N1–N5 (per-file counts in the source table).
- Go: `go test ./...` in `iso8583-sim/` is `ok` for `internal/gateway`, `internal/tcpserver`, `iso8583` and
  `issuer` (Go 1.27.5, same commit and date). That is **40** top-level tests, **54** with subtests, 0 failures.
