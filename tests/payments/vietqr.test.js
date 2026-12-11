const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
  crc16Ccitt,
  buildVietQrPayload,
  parseTlv,
  verifyVietQrCrc,
  NAPAS_GUID
} = require("../../neoviet360-backend/src/payments/vietqr");
const {
  encodeQrMatrix,
  renderQrSvg,
  _internals: qrInternals
} = require("../../neoviet360-backend/src/payments/qrSvg");

// Helper: evaluate RS polynomial at alpha^0 .. alpha^(ecCount-1); all syndromes must be 0
function assertRsSyndromesZero(dataBlock, ecBlock) {
  const codeword = [...dataBlock, ...ecBlock];
  for (let i = 0; i < ecBlock.length; i++) {
    const x = qrInternals.GF_EXP[i];
    let val = 0;
    for (let j = 0; j < codeword.length; j++) {
      val = qrInternals.gfMul(val, x) ^ codeword[j];
    }
    assert.equal(val, 0, `RS syndrome ${i} must be 0, got ${val}`);
  }
}

// Helper: read bits back out of a rendered QR matrix, unmask, and decode Byte-mode text
function decodeMatrixByteMode(qr) {
  const { size: n, matrix, isFunction, mask, version, dataBlocks } = qr;
  const bits = [];
  let upward = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (isFunction[r][c]) continue;
        let bit = matrix[r][c];
        if (qrInternals.maskCondition(mask, r, c)) bit ^= 1;
        bits.push(bit);
      }
    }
    upward = !upward;
  }

  const totalDataCw = dataBlocks.reduce((s, b) => s + b.length, 0);
  const interleaved = [];
  for (let i = 0; i < totalDataCw; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    interleaved.push(b);
  }

  // De-interleave data blocks
  const blockCount = dataBlocks.length;
  const reconstructed = dataBlocks.map((b) => new Array(b.length));
  const maxLen = Math.max(...dataBlocks.map((b) => b.length));
  let idx = 0;
  for (let col = 0; col < maxLen; col++) {
    for (let blk = 0; blk < blockCount; blk++) {
      if (col < dataBlocks[blk].length) {
        reconstructed[blk][col] = interleaved[idx++];
      }
    }
  }
  const streamBytes = reconstructed.flat();
  const streamBits = [];
  for (const byte of streamBytes) {
    for (let i = 7; i >= 0; i--) streamBits.push((byte >>> i) & 1);
  }
  const readBits = (pos, len) => {
    let v = 0;
    for (let i = 0; i < len; i++) v = (v << 1) | streamBits[pos + i];
    return v;
  };
  const mode = readBits(0, 4);
  assert.equal(mode, 0b0100, "Mode indicator must be Byte mode (0100)");
  const countBits = version <= 9 ? 8 : 16;
  const byteLen = readBits(4, countBits);
  const out = Buffer.alloc(byteLen);
  let pos = 4 + countBits;
  for (let i = 0; i < byteLen; i++) {
    out[i] = readBits(pos, 8);
    pos += 8;
  }
  return out.toString("utf8");
}

describe("VietQR EMVCo / NAPAS Builder", () => {
  it("computes standard CRC-16/CCITT-FALSE check value 29B1 for '123456789'", () => {
    assert.equal(crc16Ccitt("123456789"), "29B1");
  });

  it("matches known-good static VietQR test vector (Techcombank 970407)", () => {
    const payload = buildVietQrPayload({
      bankBin: "970407",
      accountNumber: "9602091996"
    });
    assert.equal(
      payload,
      "00020101021138540010A00000072701240006970407011096020919960208QRIBFTTA53037045802VN630434A0"
    );
    assert.equal(verifyVietQrCrc(payload), true);
  });

  it("matches known-good dynamic VietQR test vector (TPBank 970423, 50000 VND, purpose 'test')", () => {
    const payload = buildVietQrPayload({
      bankBin: "970423",
      accountNumber: "mynamebvh",
      amountVnd: 50000,
      purpose: "test"
    });
    assert.equal(
      payload,
      "00020101021238530010A000000727012300069704230109mynamebvh0208QRIBFTTA53037045405500005802VN62080804test6304AB76"
    );
    assert.equal(verifyVietQrCrc(payload), true);

    const parsed = parseTlv(payload);
    assert.equal(parsed["00"], "01");
    assert.equal(parsed["01"], "12");
    assert.equal(parsed["53"], "704");
    assert.equal(parsed["54"], "50000");
    assert.equal(parsed["58"], "VN");
    assert.equal(parsed["63"], "AB76");

    const tag38 = parseTlv(parsed["38"]);
    assert.equal(tag38["00"], NAPAS_GUID);
    assert.equal(tag38["02"], "QRIBFTTA");
    const benef = parseTlv(tag38["01"]);
    assert.equal(benef["00"], "970423");
    assert.equal(benef["01"], "mynamebvh");

    const tag62 = parseTlv(parsed["62"]);
    assert.equal(tag62["08"], "test");
  });

  it("supports BigInt VND amounts and sanitizes Vietnamese diacritics in purpose", () => {
    const payload = buildVietQrPayload({
      bankBin: "970436",
      accountNumber: "1017588888",
      amountVnd: 2500000n,
      purpose: "NV7K9P2M4X1Q Thanh toán cà phê"
    });
    assert.equal(verifyVietQrCrc(payload), true);
    const parsed = parseTlv(payload);
    assert.equal(parsed["54"], "2500000");
    assert.equal(parseTlv(parsed["62"])["08"], "NV7K9P2M4X1Q Thanh toan ca phe");
  });

  it("rejects non-integer VND, zero/negative amounts, and invalid BINs", () => {
    assert.throws(() => buildVietQrPayload({ bankBin: "123", accountNumber: "123456" }), /6-digit/);
    assert.throws(() => buildVietQrPayload({ bankBin: "970436", accountNumber: "123456", amountVnd: 50000.5 }), /positive integer/);
    assert.throws(() => buildVietQrPayload({ bankBin: "970436", accountNumber: "123456", amountVnd: 0 }), /positive integer/);
    assert.throws(() => buildVietQrPayload({ bankBin: "970436", accountNumber: "123456", amountVnd: -100 }), /positive integer/);
    assert.throws(() => buildVietQrPayload({ bankBin: "970436", accountNumber: "" }), /accountNumber/);
  });
});

describe("Self-Contained SVG QR Code Generator (ISO/IEC 18004)", () => {
  it("encodes realistic VietQR payloads with valid finder, timing, RS syndromes, and exact round-trip decode", () => {
    const payloads = [
      "HELLO",
      buildVietQrPayload({ bankBin: "970407", accountNumber: "9602091996" }),
      buildVietQrPayload({
        bankBin: "970436",
        accountNumber: "101758888899",
        amountVnd: 1250000,
        purpose: "NV9X8K7M6P5Q"
      }),
      buildVietQrPayload({
        bankBin: "970422",
        accountNumber: "09876543210123",
        amountVnd: 99500000,
        purpose: "NV1A2B3C4D5E Hoa don ban le cua hang"
      })
    ];

    for (const payload of payloads) {
      const qr = encodeQrMatrix(payload);
      const { size: n, matrix, dataBlocks, ecBlocks } = qr;

      // 1. Finder patterns (7x7 outer dark border + 3x3 dark core) at 3 corners
      for (const [r0, c0] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
        assert.equal(matrix[r0][c0], 1);
        assert.equal(matrix[r0 + 3][c0 + 3], 1);
        assert.equal(matrix[r0 + 1][c0 + 1], 0);
      }

      // 2. Dark module always present at (4*V + 9, 8) === (n - 8, 8)
      assert.equal(matrix[n - 8][8], 1);

      // 3. Timing patterns alternate dark/light on row 6 and col 6
      for (let i = 8; i < n - 8; i++) {
        assert.equal(matrix[6][i], i % 2 === 0 ? 1 : 0);
        assert.equal(matrix[i][6], i % 2 === 0 ? 1 : 0);
      }

      // 4. Every Reed-Solomon block has zero syndromes
      for (let b = 0; b < dataBlocks.length; b++) {
        assertRsSyndromesZero(dataBlocks[b], ecBlocks[b]);
      }

      // 5. Decoding the unmasked data stream from the matrix recovers exact original payload
      assert.equal(decodeMatrixByteMode(qr), payload);

      // 6. SVG rendering produces self-contained inline SVG without external URLs
      const svg = renderQrSvg(payload);
      assert.ok(svg.startsWith("<svg "));
      assert.ok(svg.endsWith("</svg>"));
      assert.ok(svg.includes("viewBox="));
      assert.ok(svg.includes("<path "));
      assert.ok(!/https?:\/\/(?!www\.w3\.org\/2000\/svg)/.test(svg));
    }
  });
});
