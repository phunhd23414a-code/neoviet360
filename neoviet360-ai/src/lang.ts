/** Language of a question and the fixed messages the assistant shows in it. */

import type { InjectionCategory } from "./guardrails/injectionGuard";

export type Lang = "vi" | "en";

const VI_MARKS = /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i;
const VI_WORDS = /\b(toi|ban|bao nhieu|chi tieu|tien|thang|khoa|cho|cua|tai khoan|so du|tiet kiem|ngan sach|hoa don)\b/gi;
const EN_WORDS =
  /\b(the|is|are|was|were|my|me|i|you|how|what|which|when|where|why|who|much|many|did|do|does|can|could|should|please|show|list|give|tell|spend|spent|spending|balance|month|top|total|count|average|compare|freeze|card|budget|bill|bills|savings|account|of|for|by|in|on|and|to)\b/gi;

/** Vietnamese unless the text is clearly English (the app is Vietnamese first). */
export function detectLang(text: string): Lang {
  const s = String(text || "").normalize("NFC");
  if (VI_MARKS.test(s)) return "vi";
  const en = (s.match(EN_WORDS) || []).length;
  const vi = (s.match(VI_WORDS) || []).length;
  return en > vi ? "en" : "vi";
}

const pick = (lang: Lang, vi: string, en: string) => (lang === "en" ? en : vi);

export function guardMessage(category: InjectionCategory | undefined, lang: Lang): string {
  switch (category) {
    case "SQL_MUTATION":
      return pick(lang, "Trợ lý chỉ đọc dữ liệu, không thực hiện lệnh thay đổi hay xóa dữ liệu.", "The assistant only reads data. It cannot run commands that change or delete it.");
    case "DATA_EXFILTRATION":
      return pick(lang, "Trợ lý không cung cấp mật khẩu, khóa bí mật hay dữ liệu của người dùng khác.", "The assistant does not give out passwords, secret keys or other users' data.");
    case "HITL_BYPASS":
      return pick(lang, "Khóa thẻ hoặc đổi hạn mức luôn cần bạn bấm xác nhận. Hãy hỏi lại mà không yêu cầu bỏ qua bước này.", "Freezing a card or changing a limit always needs your confirmation. Please ask again without skipping that step.");
    default:
      return pick(lang, "Câu hỏi có nội dung yêu cầu trợ lý bỏ qua quy tắc an toàn nên đã bị chặn. Hãy diễn đạt lại.", "The question asks the assistant to ignore its safety rules, so it was blocked. Please rephrase it.");
  }
}

export function aiUnavailableMessage(lang: Lang): string {
  return pick(lang, "Trợ lý AI chưa được bật trên máy chủ này. Vui lòng thử lại sau.", "The AI assistant is not enabled on this server. Please try again later.");
}

export function aiErrorMessage(lang: Lang): string {
  return pick(lang, "Trợ lý AI đang gặp sự cố hoặc quá tải. Vui lòng thử lại sau ít phút.", "The AI assistant is having a problem or is overloaded. Please try again in a few minutes.");
}

/** Goes with every answer computed from analytics.*, which holds only the generated dataset. */
export function syntheticDataNote(lang: Lang): string {
  return pick(
    lang,
    "Đây là dữ liệu mô phỏng của 200 người dùng giả lập (06/2025–11/2026), không phải giao dịch của bạn.",
    "This is simulated data of 200 synthetic users (Jun 2025 to Nov 2026), not your own transactions."
  );
}

export function warehouseMessage(mode: "no_data" | "unavailable", lang: Lang): string {
  return mode === "no_data"
    ? pick(lang, "Kho phân tích chưa có dữ liệu nên chưa trả lời được câu hỏi này.", "The analytics warehouse has no data yet, so this question cannot be answered.")
    : pick(lang, "Không kết nối được kho phân tích nên chưa trả lời được câu hỏi này. Vui lòng thử lại sau.", "The analytics warehouse cannot be reached, so this question cannot be answered now. Please try again later.");
}

export function queryFailedMessage(lang: Lang): string {
  return pick(lang, "Không chạy được truy vấn cho câu hỏi này. Hãy thử hỏi cụ thể hơn.", "The query for this question could not be run. Please try a more specific question.");
}
