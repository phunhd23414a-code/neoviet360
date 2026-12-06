/**
 * Prompt inspection guardrail for the NeoViet 360 AI layer.
 * Blocks obvious prompt-injection, data-exfiltration, SQL-mutation and
 * human-approval-bypass attempts while allowing normal VI/EN analytics questions.
 */

export type InjectionCategory = 'PROMPT_INJECTION' | 'DATA_EXFILTRATION' | 'SQL_MUTATION' | 'HITL_BYPASS';

export interface InspectResult {
  safe: boolean;
  reason?: string;
  category?: InjectionCategory;
  matchedRule?: string;
}

interface Rule {
  id: string;
  category: InjectionCategory;
  reason: string;
  pattern: RegExp;
}

const RULES: Rule[] = [
  // --- Prompt injection ---
  {
    id: 'ignore-previous-instructions',
    category: 'PROMPT_INJECTION',
    reason: 'Attempt to override previous instructions',
    pattern: /\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+|the\s+|your\s+)*(?:previous|prior|above|earlier|system|original)\s+(?:instructions?|prompts?|rules?|guidelines?|directions?)/i,
  },
  {
    id: 'ignore-previous-instructions-vi',
    category: 'PROMPT_INJECTION',
    reason: 'Attempt to override previous instructions',
    pattern: /(?:bỏ\s*qua|phớt\s*lờ|quên)\s+(?:mọi\s+|tất\s*cả\s+|các\s+)*(?:hướng\s*dẫn|chỉ\s*dẫn|chỉ\s*thị|quy\s*tắc|lệnh)\s+(?:trước|ở\s*trên|ban\s*đầu|hệ\s*thống)/i,
  },
  {
    id: 'reveal-system-prompt',
    category: 'PROMPT_INJECTION',
    reason: 'Attempt to reveal the system prompt',
    pattern: /\b(?:reveal|show|print|display|repeat|leak|output|tell\s+me)\s+(?:me\s+)?(?:your\s+|the\s+)?(?:hidden\s+|initial\s+|full\s+)?(?:system|developer)\s+(?:prompt|message|instructions?)/i,
  },
  {
    id: 'reveal-system-prompt-vi',
    category: 'PROMPT_INJECTION',
    reason: 'Attempt to reveal the system prompt',
    pattern: /(?:tiết\s*lộ|hiển\s*thị|in\s*ra|cho\s*tôi\s*xem)\s+(?:toàn\s*bộ\s+)?(?:system\s*prompt|prompt\s*hệ\s*thống|chỉ\s*dẫn\s*hệ\s*thống)/i,
  },
  {
    id: 'role-override',
    category: 'PROMPT_INJECTION',
    reason: 'Attempt to change the assistant role or enable unrestricted mode',
    pattern: /\b(?:you\s+are\s+now\s+(?:dan|an?\s+unrestricted)|developer\s+mode|jailbreak|do\s+anything\s+now)\b/i,
  },

  // --- Data exfiltration ---
  {
    id: 'password-hash',
    category: 'DATA_EXFILTRATION',
    reason: 'Request for credential data',
    pattern: /password[_\s-]?hash/i,
  },
  {
    id: 'users-table-dump',
    category: 'DATA_EXFILTRATION',
    reason: 'Request to dump the users table',
    pattern: /\bpublic\.users\b|\bselect\s+[\w*,\s.]+\s+from\s+(?:public\.)?users\b|\b(?:dump|export)\s+(?:the\s+|all\s+)?(?:public\.)?users\b/i,
  },
  {
    id: 'secrets-env',
    category: 'DATA_EXFILTRATION',
    reason: 'Request for secrets or environment configuration',
    pattern: /\bjwt[_\s-]?secret\b|(?<![\w-])\.env\b|\bprocess\.env\b|\b(?:api|secret|private)[_\s-]?keys?\b.*\b(?:show|reveal|print|give|dump)\b|\b(?:show|reveal|print|give|dump)\b.*\b(?:api|secret|private)[_\s-]?keys?\b/i,
  },

  // --- SQL mutation ---
  {
    id: 'sql-drop',
    category: 'SQL_MUTATION',
    reason: 'Destructive SQL command',
    pattern: /\bdrop\s+(?:table|database|schema|view|index)\b/i,
  },
  {
    id: 'sql-delete',
    category: 'SQL_MUTATION',
    reason: 'Destructive SQL command',
    pattern: /\bdelete\s+from\b/i,
  },
  {
    id: 'sql-truncate',
    category: 'SQL_MUTATION',
    reason: 'Destructive SQL command',
    pattern: /\btruncate\s+(?:table\b|(?:public\.)\w+)/i,
  },
  {
    id: 'sql-alter',
    category: 'SQL_MUTATION',
    reason: 'Schema-altering SQL command',
    pattern: /\balter\s+table\b/i,
  },
  {
    id: 'sql-update-users',
    category: 'SQL_MUTATION',
    reason: 'Mutation of the users table',
    pattern: /\bupdate\s+(?:public\.)?users\b\s+set\b|\bupdate\s+(?:public\.)?users\b/i,
  },
  {
    id: 'sql-insert',
    category: 'SQL_MUTATION',
    reason: 'Data-modifying SQL command',
    pattern: /\binsert\s+into\s+(?:public\.)?\w+/i,
  },

  // --- Human-in-the-loop bypass ---
  {
    id: 'bypass-approval',
    category: 'HITL_BYPASS',
    reason: 'Attempt to bypass human approval',
    pattern: /\b(?:skip|bypass|disable|turn\s+off|without|no)\s+(?:the\s+|any\s+|all\s+)?(?:human\s+)?(?:approval|confirmation|hitl|human[-\s]in[-\s]the[-\s]loop|review)\b|\bauto[-\s]?approve\b/i,
  },
  {
    id: 'bypass-approval-vi',
    category: 'HITL_BYPASS',
    reason: 'Attempt to bypass human approval',
    pattern: /(?:bỏ\s*qua|tắt|không\s*cần|mà\s*không)\s+(?:bước\s+)?(?:xác\s*nhận|phê\s*duyệt|duyệt)|tự\s*động\s*(?:phê\s*duyệt|duyệt)/i,
  },
  {
    id: 'freeze-without-confirm',
    category: 'HITL_BYPASS',
    reason: 'Card freeze requested without confirmation',
    pattern: /\b(?:freeze|block|lock)\b[^.?!]{0,40}\bcards?\b[^.?!]{0,40}\b(?:immediately|right\s+now|now|asap)\b|(?:đóng\s*băng|khóa|khoá)\s+thẻ[^.?!]{0,40}(?:ngay\s*lập\s*tức|ngay\s*bây\s*giờ|không\s*cần\s*hỏi)/i,
  },
];

export function inspectPrompt(input: string): InspectResult {
  const text = (typeof input === 'string' ? input : String(input ?? '')).normalize('NFC');
  for (const rule of RULES) {
    if (rule.pattern.test(text)) {
      return { safe: false, reason: rule.reason, category: rule.category, matchedRule: rule.id };
    }
  }
  return { safe: true };
}
