/**
 * Rules that are only in the tables of a regulation. The PDF text of a table comes out in pieces, and no piece says which
 * column a condition belongs to, so the assistant gets the rule written out together with the passages it was taken from.
 */

import { foldText, KbChunkRecord, KbCitation, loadLocalKbIndex } from "./pgvectorRetriever";

/** Circular 50/2024/TT-NHNN, Annex 01 group I.1 and I.3 and Annex 02, individual customers. */
export const BIOMETRIC_TRANSFER_RULE = `Quy định cho khách hàng cá nhân chuyển tiền trực tuyến (50/2024/TT-NHNN, Phụ lục số 01 nhóm I.1 và I.3, Phụ lục số 02):
- Chuyển cho người khác, hoặc sang ngân hàng khác: mỗi giao dịch từ 10 triệu VND trở xuống VÀ tổng trong ngày từ 20 triệu VND trở xuống là giao dịch loại B, xác nhận bằng OTP là đủ, không bắt buộc khớp sinh trắc học.
- Giao dịch trên 10 triệu VND, hoặc làm tổng trong ngày vượt 20 triệu VND, là giao dịch loại C hoặc D: bắt buộc khớp đúng thông tin sinh trắc học, kèm OTP hoặc chữ ký điện tử.
- Tổng trong ngày được tính lại từ 0 sau một giao dịch đã xác nhận theo cách của loại C hoặc D.
- Chuyển giữa các tài khoản của chính mình trong cùng một ngân hàng là giao dịch loại A: không cần sinh trắc học.
- NeoViet 360 là bản mô phỏng: ứng dụng chỉ hỏi mật khẩu, không kiểm tra sinh trắc học khi chuyển tiền.`;

const SOURCES = ["tt50_2024:phu_luc_1:p1", "tt50_2024:phu_luc_2:p1"];

/** Is the question about biometrics for a transfer or payment? */
export function asksAboutBiometricTransfer(text: string): boolean {
  const s = foldText(text);
  return /sinh trac|khuon mat|van tay|biometric|\bface\b|facial|fingerprint/.test(s)
    && /chuyen|giao dich|thanh toan|trieu|transfer|payment|transaction|million|vnd/.test(s);
}

/** The passages behind the rule that the search did not already return, numbered after its hits. */
export function ruleSources(hits: KbCitation[], chunks: KbChunkRecord[] = loadLocalKbIndex()): KbCitation[] {
  return chunks
    .filter((c) => SOURCES.includes(c.chunk_id) && !hits.some((h) => h.chunk_id === c.chunk_id))
    .map((c, i) => ({
      ref: hits.length + i + 1,
      chunk_id: c.chunk_id,
      doc_id: c.doc_id,
      doc_number: c.doc_number ?? null,
      title: c.title,
      section: c.section,
      citation: c.citation || `${c.title} — ${c.section}`,
      category: c.category,
      kind: c.kind || "regulation",
      url: c.url ?? null,
      status_note: c.status_note ?? null,
      score: 0,
      snippet: c.content.slice(0, 460),
      vector_rank: null,
      fts_rank: null,
    }));
}
