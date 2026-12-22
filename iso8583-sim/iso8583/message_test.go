package iso8583

import (
	"bytes"
	"errors"
	"strings"
	"testing"
)

func fullAuth() *Message {
	m := NewMessage("0100")
	m.Fields = map[int]string{
		2:  "4111111111111111",
		3:  "000000",
		4:  "000000150000",
		7:  "1222093015",
		11: "000123",
		12: "163015",
		13: "1222",
		14: "2912",
		22: "010",
		37: "000000000777",
		41: "TERM0001",
		42: "NEOVIET-MERCH01",
		49: "704",
	}
	return m
}

func allFields() *Message {
	m := fullAuth()
	m.MTI = "0110"
	m.Fields[38] = "A00001"
	m.Fields[39] = "00"
	m.Fields[70] = "301"
	m.Fields[90] = "0100000123" + "1222093015" + strings.Repeat("0", 22)
	return m
}

func TestRoundTripAllFields(t *testing.T) {
	m := allFields()
	if len(m.Fields) != len(Specs) {
		t.Fatalf("test message covers %d fields, Specs has %d", len(m.Fields), len(Specs))
	}
	b, err := m.Pack()
	if err != nil {
		t.Fatalf("pack: %v", err)
	}
	got, err := Unpack(b)
	if err != nil {
		t.Fatalf("unpack: %v", err)
	}
	if got.MTI != m.MTI {
		t.Fatalf("MTI %q != %q", got.MTI, m.MTI)
	}
	for n, v := range m.Fields {
		if got.Fields[n] != v {
			t.Errorf("field %d: got %q want %q", n, got.Fields[n], v)
		}
	}
	if len(got.Fields) != len(m.Fields) {
		t.Errorf("field count %d != %d", len(got.Fields), len(m.Fields))
	}
	again, err := got.Pack()
	if err != nil || !bytes.Equal(again, b) {
		t.Fatalf("repack differs: %v", err)
	}
}

func TestPrimaryBitmapKnownVector(t *testing.T) {
	// Fields 2,3,4,7 | 11,12,13,14 | 22 | 37 | 41,42 | 49, worked out by hand:
	// byte0 0x40|0x20|0x10|0x02=0x72, byte1 0x20|0x10|0x08|0x04=0x3C, byte2 bit22=0x04,
	// byte3 0, byte4 bit37=0x08, byte5 bits41,42=0xC0, byte6 bit49=0x80, byte7 0.
	b, err := fullAuth().Pack()
	if err != nil {
		t.Fatal(err)
	}
	if string(b[:4]) != "0100" {
		t.Fatalf("mti %q", b[:4])
	}
	if got := Hex(b[4:12]); got != "723c040008c08000" {
		t.Fatalf("bitmap %s, want 723c040008c08000", got)
	}
	// Field 2 is LLVAR: "16" + PAN immediately after the bitmap.
	if string(b[12:30]) != "164111111111111111" {
		t.Fatalf("field 2 encoding %q", b[12:30])
	}
}

func TestSecondaryBitmap(t *testing.T) {
	m := NewMessage("0800")
	m.Fields = map[int]string{7: "1222093015", 11: "000001", 70: "301"}
	b, err := m.Pack()
	if err != nil {
		t.Fatal(err)
	}
	// bit1 (secondary) + bit7 = 0x82, bit11 -> byte1 0x20; secondary: bit70 -> byte 8 (65-72), 0x04.
	if got := Hex(b[4:20]); got != "82200000000000000400000000000000" {
		t.Fatalf("bitmaps %s", got)
	}
	got, err := Unpack(b)
	if err != nil || got.Fields[70] != "301" {
		t.Fatalf("unpack: %v %v", got, err)
	}
	// No field > 64: no secondary bitmap.
	b2, _ := fullAuth().Pack()
	if b2[4]&0x80 != 0 {
		t.Fatal("secondary bit set without fields > 64")
	}
}

func TestLLVARBounds(t *testing.T) {
	for _, tc := range []struct {
		pan string
		ok  bool
	}{
		{strings.Repeat("4", 11), false},
		{strings.Repeat("4", 12), true},
		{strings.Repeat("4", 19), true},
		{strings.Repeat("4", 20), false},
		{"", false},
	} {
		m := fullAuth()
		m.Fields[2] = tc.pan
		_, err := m.Pack()
		if (err == nil) != tc.ok {
			t.Errorf("len %d: err=%v want ok=%v", len(tc.pan), err, tc.ok)
		}
		if err != nil && !errors.Is(err, ErrLength) {
			t.Errorf("len %d: want ErrLength, got %v", len(tc.pan), err)
		}
	}
	// Wire-level: LL prefix of 20 must be rejected even if the bytes are there.
	b, _ := fullAuth().Pack()
	bad := append([]byte{}, b[:12]...)
	bad = append(bad, "20"...)
	bad = append(bad, strings.Repeat("4", 20)...)
	bad = append(bad, b[30:]...)
	if _, err := Unpack(bad); !errors.Is(err, ErrLength) {
		t.Fatalf("LL=20: want ErrLength, got %v", err)
	}
	// Non-numeric length prefix.
	bad2 := append([]byte{}, b...)
	bad2[12] = 'x'
	if _, err := Unpack(bad2); !errors.Is(err, ErrLength) {
		t.Fatalf("LL=x6: want ErrLength, got %v", err)
	}
}

func TestInvalidInputs(t *testing.T) {
	good, _ := fullAuth().Pack()
	cases := map[string]struct {
		b    []byte
		want error
	}{
		"empty":        {nil, ErrShortMessage},
		"short":        {good[:10], ErrShortMessage},
		"bad mti":      {append([]byte("01A0"), good[4:]...), ErrInvalidMTI},
		"truncated":    {good[:len(good)-3], ErrTruncated},
		"trailing":     {append(append([]byte{}, good...), '0'), ErrTrailingBytes},
		"no fields":    {append([]byte("0100"), make([]byte, 8)...), ErrNoFields},
		"missing 2nd":  {append([]byte("0800"), 0x80, 0, 0, 0, 0, 0, 0, 0), ErrShortMessage},
		"empty 2nd":    {append(append([]byte("0800"), 0x82, 0, 0, 0, 0, 0, 0, 0), append(make([]byte, 8), "1222093015"...)...), ErrEmptySecondary},
		"unknown fld5": {append([]byte("0100"), 0x08, 0, 0, 0, 0, 0, 0, 0), ErrUnknownField},
	}
	for name, tc := range cases {
		if _, err := Unpack(tc.b); !errors.Is(err, tc.want) {
			t.Errorf("%s: got %v, want %v", name, err, tc.want)
		}
	}
	// Charset: letter in numeric amount.
	bad := append([]byte{}, good...)
	idx := bytes.Index(bad, []byte("000000150000"))
	bad[idx] = 'X'
	if _, err := Unpack(bad); !errors.Is(err, ErrCharset) {
		t.Errorf("charset: got %v", err)
	}
	var fe *FieldError
	if _, err := Unpack(bad); !errors.As(err, &fe) || fe.Field != 4 {
		t.Errorf("want FieldError on field 4, got %v", err)
	}
}

func TestPackValidation(t *testing.T) {
	m := fullAuth()
	m.Fields[5] = "1"
	if _, err := m.Pack(); !errors.Is(err, ErrUnknownField) {
		t.Errorf("unknown field: %v", err)
	}
	m = fullAuth()
	m.Fields[1] = "x"
	if _, err := m.Pack(); !errors.Is(err, ErrUnknownField) {
		t.Errorf("field 1: %v", err)
	}
	m = fullAuth()
	m.MTI = "100"
	if _, err := m.Pack(); !errors.Is(err, ErrInvalidMTI) {
		t.Errorf("mti: %v", err)
	}
	m = fullAuth()
	m.Fields[41] = "TERM\x01001"
	if _, err := m.Pack(); !errors.Is(err, ErrCharset) {
		t.Errorf("ans control char: %v", err)
	}
	m = fullAuth()
	m.Fields[37] = "00000000077!"
	if _, err := m.Pack(); !errors.Is(err, ErrCharset) {
		t.Errorf("an punctuation: %v", err)
	}
	m = fullAuth()
	m.Fields[4] = "150000"
	if _, err := m.Pack(); !errors.Is(err, ErrLength) {
		t.Errorf("fixed length: %v", err)
	}
	if _, err := NewMessage("0100").Pack(); !errors.Is(err, ErrNoFields) {
		t.Errorf("no fields: %v", err)
	}
	if err := NewMessage("0100").Set(99, "1"); !errors.Is(err, ErrUnknownField) {
		t.Errorf("Set unknown: %v", err)
	}
}

func TestMasking(t *testing.T) {
	if got := MaskPAN("4111111111111111"); got != "411111******1111" {
		t.Fatalf("MaskPAN %q", got)
	}
	if got := MaskPAN("12345"); got != "*****" {
		t.Fatalf("short %q", got)
	}
	b, _ := fullAuth().Pack()
	masked := MaskPANBytes(b)
	if bytes.Contains(masked, []byte("4111111111111111")) {
		t.Fatal("PAN visible in masked bytes")
	}
	if !bytes.Contains(masked, []byte("16411111******1111")) {
		t.Fatalf("unexpected masked bytes %q", masked)
	}
	if strings.Contains(MaskedHex(b), Hex([]byte("4111111111111111"))) {
		t.Fatal("PAN visible in masked hex")
	}
	// Unparseable input: everything after MTI+bitmap is redacted.
	garbage := append(append([]byte{}, b...), '9')
	if bytes.Contains(MaskPANBytes(garbage), []byte("4111111111111111")) {
		t.Fatal("PAN visible in masked garbage")
	}
	if !bytes.Equal(b, func() []byte { c, _ := fullAuth().Pack(); return c }()) {
		t.Fatal("masking mutated input")
	}
}

func TestHexHelpers(t *testing.T) {
	b, err := FromHex("30 31 0a")
	if err != nil || string(b) != "01\n" {
		t.Fatalf("FromHex: %q %v", b, err)
	}
	d := HexDump([]byte("0100ABC"))
	if !strings.HasPrefix(d, "0000  30 31 30 30 41 42 43") || !strings.Contains(d, "|0100ABC|") {
		t.Fatalf("HexDump:\n%s", d)
	}
}

func TestLuhn(t *testing.T) {
	for _, p := range []string{"4111111111111111", "5555555555554444", "4000000000000002", "4012888888881881"} {
		if !Luhn(p) {
			t.Errorf("%s should pass Luhn", p)
		}
	}
	for _, p := range []string{"4111111111111112", "", "1", "41111111111111a1"} {
		if Luhn(p) {
			t.Errorf("%q should fail Luhn", p)
		}
	}
}
