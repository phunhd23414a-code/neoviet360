const NAPAS_GUID = "A000000727";
const SERVICE_CODE_ACCOUNT = "QRIBFTTA";
const SERVICE_CODE_CARD = "QRIBFTTC";
const CURRENCY_VND = "704";
const COUNTRY_VN = "VN";

const VIETNAM_BANKS = [
  { bin: "970436", code: "VCB", name: "Vietcombank" },
  { bin: "970407", code: "TCB", name: "Techcombank" },
  { bin: "970422", code: "MB", name: "MBBank" },
  { bin: "970418", code: "BIDV", name: "BIDV" },
  { bin: "970415", code: "ICB", name: "VietinBank" },
  { bin: "970416", code: "ACB", name: "ACB" },
  { bin: "970432", code: "VPB", name: "VPBank" },
  { bin: "970423", code: "TPB", name: "TPBank" },
  { bin: "970403", code: "STB", name: "Sacombank" },
  { bin: "970405", code: "VBA", name: "Agribank" },
  { bin: "970448", code: "OCB", name: "OCB" },
  { bin: "970437", code: "HDB", name: "HDBank" },
  { bin: "970441", code: "VIB", name: "VIB" },
  { bin: "970443", code: "SHB", name: "SHB" },
  { bin: "970426", code: "MSB", name: "MSB" }
];

/**
 * CRC-16/CCITT-FALSE (ISO/IEC 13239) as required by EMVCo QR Code Specification.
 * Polynomial: 0x1021, Init: 0xFFFF, RefIn: false, RefOut: false, XorOut: 0x0000.
 * Standard check vector: crc16Ccitt("123456789") === "29B1".
 */
function crc16Ccitt(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf8");
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

function tlv(tag, value) {
  const tagStr = String(tag);
  if (!/^\d{2}$/.test(tagStr)) {
    throw new Error(`Invalid EMVCo tag: ${tagStr}`);
  }
  const valStr = String(value);
  const byteLen = Buffer.byteLength(valStr, "utf8");
  if (byteLen > 99) {
    throw new Error(`EMVCo TLV value for tag ${tagStr} exceeds 99 bytes (${byteLen})`);
  }
  return `${tagStr}${String(byteLen).padStart(2, "0")}${valStr}`;
}

function sanitizePurpose(purpose) {
  if (purpose === undefined || purpose === null) return "";
  // Strip diacritics and non-printable/unsupported characters so all Vietnamese banking apps scan reliably
  return String(purpose)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .replace(/[^A-Za-z0-9 _\-./]/g, "")
    .trim()
    .slice(0, 50);
}

/**
 * Build an EMVCo / NAPAS 247 VietQR Merchant-Presented Mode payload string.
 *
 * @param {object} params
 * @param {string} params.bankBin 6-digit NAPAS bank BIN (e.g. "970436")
 * @param {string} params.accountNumber Beneficiary bank account number
 * @param {number|bigint|string} [params.amountVnd] Integer VND amount (omit for static QR)
 * @param {string} [params.purpose] Transfer content / payment reference code (Tag 62 -> 08)
 * @param {string} [params.serviceCode] "QRIBFTTA" (account, default) or "QRIBFTTC" (card)
 */
function buildVietQrPayload({
  bankBin,
  accountNumber,
  amountVnd,
  purpose,
  serviceCode = SERVICE_CODE_ACCOUNT
}) {
  const bin = String(bankBin || "").trim();
  if (!/^\d{6}$/.test(bin)) {
    throw new Error("bankBin must be a 6-digit NAPAS BIN");
  }

  const account = String(accountNumber || "").trim();
  if (!account || account.length > 32 || !/^[A-Za-z0-9]+$/.test(account)) {
    throw new Error("accountNumber must be 1-32 alphanumeric characters");
  }

  if (serviceCode !== SERVICE_CODE_ACCOUNT && serviceCode !== SERVICE_CODE_CARD) {
    throw new Error(`Unsupported NAPAS service code: ${serviceCode}`);
  }

  let amountStr = null;
  if (amountVnd !== undefined && amountVnd !== null && amountVnd !== "") {
    if (typeof amountVnd === "bigint") {
      if (amountVnd <= 0n) throw new Error("amountVnd must be a positive integer");
      amountStr = amountVnd.toString();
    } else if (typeof amountVnd === "number") {
      if (!Number.isSafeInteger(amountVnd) || amountVnd <= 0) {
        throw new Error("amountVnd must be a positive integer");
      }
      amountStr = String(amountVnd);
    } else if (typeof amountVnd === "string") {
      const trimmed = amountVnd.trim();
      if (!/^[1-9]\d*$/.test(trimmed)) {
        throw new Error("amountVnd must be a positive integer");
      }
      amountStr = trimmed;
    } else {
      throw new Error("amountVnd must be a positive integer");
    }
    if (amountStr.length > 13) {
      throw new Error("amountVnd exceeds EMVCo 13-digit limit");
    }
  }

  const isDynamic = amountStr !== null;
  const beneficiaryOrg = tlv("00", bin) + tlv("01", account);
  const merchantAccountInfo =
    tlv("00", NAPAS_GUID) +
    tlv("01", beneficiaryOrg) +
    tlv("02", serviceCode);

  const parts = [
    tlv("00", "01"),
    tlv("01", isDynamic ? "12" : "11"),
    tlv("38", merchantAccountInfo),
    tlv("53", CURRENCY_VND)
  ];

  if (isDynamic) {
    parts.push(tlv("54", amountStr));
  }

  parts.push(tlv("58", COUNTRY_VN));

  const cleanPurpose = sanitizePurpose(purpose);
  if (cleanPurpose) {
    parts.push(tlv("62", tlv("08", cleanPurpose)));
  }

  const withoutCrc = `${parts.join("")}6304`;
  return `${withoutCrc}${crc16Ccitt(withoutCrc)}`;
}

/**
 * Parse a flat EMVCo TLV string into a tag->value map (for testing & verification).
 */
function parseTlv(str) {
  const result = {};
  let i = 0;
  while (i < str.length) {
    if (i + 4 > str.length) {
      throw new Error(`Truncated TLV header at offset ${i}`);
    }
    const tag = str.slice(i, i + 2);
    const len = parseInt(str.slice(i + 2, i + 4), 10);
    if (Number.isNaN(len) || i + 4 + len > str.length) {
      throw new Error(`Invalid TLV length for tag ${tag} at offset ${i}`);
    }
    result[tag] = str.slice(i + 4, i + 4 + len);
    i += 4 + len;
  }
  return result;
}

function verifyVietQrCrc(payload) {
  if (typeof payload !== "string" || payload.length < 8) return false;
  const body = payload.slice(0, -4);
  const provided = payload.slice(-4).toUpperCase();
  if (!body.endsWith("6304")) return false;
  return crc16Ccitt(body) === provided;
}

module.exports = {
  NAPAS_GUID,
  SERVICE_CODE_ACCOUNT,
  SERVICE_CODE_CARD,
  CURRENCY_VND,
  COUNTRY_VN,
  VIETNAM_BANKS,
  crc16Ccitt,
  tlv,
  sanitizePurpose,
  buildVietQrPayload,
  parseTlv,
  verifyVietQrCrc
};
