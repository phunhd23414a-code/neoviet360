package iso8583

import (
	"bytes"
	"errors"
	"strings"
	"testing"
)

// panRuns returns every substring of pan with length >= 12, plus the hex
// encoding of each (hex request dumps would carry the PAN that way).
func panRuns(pan string) []string {
	var out []string
	for l := 12; l <= len(pan); l++ {
		for i := 0; i+l <= len(pan); i++ {
			sub := pan[i : i+l]
			out = append(out, sub, Hex([]byte(sub)))
		}
	}
	return out
}

func assertNoPANRun(t *testing.T, what, s, pan string) {
	t.Helper()
	for _, r := range panRuns(pan) {
		if strings.Contains(s, r) {
			t.Fatalf("%s leaks PAN run %q: %q", what, r, s)
		}
	}
}

// malformedWithPAN returns messages that fail Unpack but carry pan somewhere.
func malformedWithPAN(t *testing.T, pan string) map[string][]byte {
	t.Helper()
	m := fullAuth()
	m.Fields[2] = pan
	good, err := m.Pack()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Unpack(good); err != nil {
		t.Fatal(err)
	}
	cat := func(parts ...[]byte) []byte { return bytes.Join(parts, nil) }
	badCharset := append([]byte{}, good...)
	// Corrupt the byte right after field 2 (first byte of field 3, n6).
	idx := bytes.Index(badCharset, []byte(pan)) + len(pan)
	badCharset[idx] = 'X'
	return map[string][]byte{
		// The original leak: MTI+bitmap made of the PAN itself.
		"bare PAN":              []byte(pan),
		"bare PAN x2":           []byte(pan + pan),
		"trailing byte":         cat(good, []byte("9")),
		"truncated after PAN":   good[:idx],
		"truncated inside PAN":  good[:idx-3],
		"bad charset after PAN": badCharset,
		"invalid MTI":           cat([]byte("AB12"), good[4:]),
		"PAN where bitmap is":   cat([]byte("0100"), []byte(pan)),
		"unknown field":         cat([]byte("0100"), []byte{0x40, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01}, []byte(pan)),
		"bad LLVAR prefix":      cat([]byte("0100"), []byte{0x40, 0, 0, 0, 0, 0, 0, 0}, []byte("9"+pan)),
	}
}

func TestMaskPANBytesMalformedNeverLeaks(t *testing.T) {
	for _, pan := range []string{"123456789012", "4111111111111111", "4000123412341234567"} {
		for name, raw := range malformedWithPAN(t, pan) {
			if _, err := Unpack(raw); err == nil {
				t.Fatalf("%s/%s: expected unpack error", pan, name)
			}
			masked := MaskPANBytes(raw)
			if len(masked) != len(raw) {
				t.Fatalf("%s: length changed", name)
			}
			for i := 4; i < len(masked); i++ {
				if masked[i] != '*' {
					t.Fatalf("%s/%s: byte %d not masked: %q", pan, name, i, masked)
				}
			}
			assertNoPANRun(t, name+" masked", string(masked), pan)
			assertNoPANRun(t, name+" hex", MaskedHex(raw), pan)
			code, _ := ErrorCode(func() error { _, err := Unpack(raw); return err }())
			if code == "" || code == "decode_error" {
				t.Fatalf("%s: unmapped error code %q", name, code)
			}
		}
	}
}

func TestSafeMTIAndErrorCode(t *testing.T) {
	if got := SafeMTI([]byte("0100xyz")); got != "0100" {
		t.Fatalf("SafeMTI %q", got)
	}
	for _, in := range []string{"", "01", "01A0zzz", "\x000100"} {
		if got := SafeMTI([]byte(in)); got != "" {
			t.Fatalf("SafeMTI(%q) = %q", in, got)
		}
	}
	// A 4-digit MTI is shown, the rest is masked.
	if got := string(MaskPANBytes([]byte("411111111111"))); got != "4111********" {
		t.Fatalf("masked %q", got)
	}
	if got := string(MaskPANBytes([]byte("AB12rest"))); got != "********" {
		t.Fatalf("masked bad MTI %q", got)
	}
	_, err := Unpack(append([]byte("0100"), 0x40, 0, 0, 0, 0, 0, 0, 0, 'x', 'y'))
	if code, field := ErrorCode(err); code != "invalid_length" || field != 2 {
		t.Fatalf("ErrorCode = %q, %d (%v)", code, field, err)
	}
	if code, _ := ErrorCode(errors.New("other")); code != "decode_error" {
		t.Fatalf("fallback %q", code)
	}
	if code, _ := ErrorCode(nil); code != "" {
		t.Fatalf("nil %q", code)
	}
}

func TestMaskPANBytesShortValidPAN(t *testing.T) {
	m := fullAuth()
	m.Fields[2] = "123456789012"
	b, err := m.Pack()
	if err != nil {
		t.Fatal(err)
	}
	assertNoPANRun(t, "masked hex", MaskedHex(b), "123456789012")
	if !bytes.Contains(MaskPANBytes(b), []byte("12123456**9012")) {
		t.Fatalf("masked %q", MaskPANBytes(b))
	}
}
