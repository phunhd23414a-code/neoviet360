package iso8583

import (
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
)

// Hex returns the lowercase hex encoding of b. It does NOT mask anything; use
// MaskedHex for anything that may contain a PAN.
func Hex(b []byte) string { return hex.EncodeToString(b) }

// FromHex decodes a hex string (whitespace is ignored).
func FromHex(s string) ([]byte, error) {
	s = strings.Join(strings.Fields(s), "")
	return hex.DecodeString(s)
}

// HexDump returns a classic 16-bytes-per-line dump (offset, hex, ASCII).
// It does NOT mask anything; feed it MaskPANBytes output for logging.
func HexDump(b []byte) string {
	var sb strings.Builder
	for off := 0; off < len(b); off += 16 {
		end := off + 16
		if end > len(b) {
			end = len(b)
		}
		fmt.Fprintf(&sb, "%04x  ", off)
		for i := off; i < off+16; i++ {
			if i < end {
				fmt.Fprintf(&sb, "%02x ", b[i])
			} else {
				sb.WriteString("   ")
			}
		}
		sb.WriteString(" |")
		for i := off; i < end; i++ {
			c := b[i]
			if c < 0x20 || c > 0x7E {
				c = '.'
			}
			sb.WriteByte(c)
		}
		sb.WriteString("|\n")
	}
	return sb.String()
}

// MaskPAN keeps the first 6 and last 4 digits and replaces the rest with '*'.
// Values shorter than 11 characters are fully masked.
func MaskPAN(pan string) string {
	if len(pan) < 11 {
		return strings.Repeat("*", len(pan))
	}
	return pan[:6] + strings.Repeat("*", len(pan)-10) + pan[len(pan)-4:]
}

// MaskPANBytes returns a copy of a raw message with the middle digits of field 2
// replaced by '*' (0x2A), so the result is safe to log or return.
//
// If the message cannot be parsed, the PAN cannot be located and nothing in
// the message has been validated, so every byte is replaced by '*' except the
// first four, and those only when they are four ASCII digits (a valid MTI).
// The bitmap is masked too: eight attacker-chosen bytes after a numeric MTI
// would otherwise be enough to carry a 12-digit PAN.
func MaskPANBytes(raw []byte) []byte {
	out := make([]byte, len(raw))
	copy(out, raw)
	_, spans, err := unpack(raw)
	if err != nil {
		keep := 0
		if len(raw) >= 4 && validateMTI(string(raw[:4])) == nil {
			keep = 4
		}
		for i := keep; i < len(out); i++ {
			out[i] = '*'
		}
		return out
	}
	if s, ok := spans[2]; ok && s.end-s.start >= 11 {
		for i := s.start + 6; i < s.end-4; i++ {
			out[i] = '*'
		}
	}
	return out
}

// MaskedHex is Hex(MaskPANBytes(raw)).
func MaskedHex(raw []byte) string { return Hex(MaskPANBytes(raw)) }

// Luhn reports whether a digit string passes the Luhn (mod 10) check.
func Luhn(pan string) bool {
	if len(pan) < 2 {
		return false
	}
	sum := 0
	double := false
	for i := len(pan) - 1; i >= 0; i-- {
		c := pan[i]
		if c < '0' || c > '9' {
			return false
		}
		d := int(c - '0')
		if double {
			d *= 2
			if d > 9 {
				d -= 9
			}
		}
		sum += d
		double = !double
	}
	return sum%10 == 0
}

// SafeMTI returns the first four bytes of raw when they are four ASCII digits,
// and "" otherwise. It is the only part of an unvalidated message that may be
// logged verbatim.
func SafeMTI(raw []byte) string {
	if len(raw) < 4 || validateMTI(string(raw[:4])) != nil {
		return ""
	}
	return string(raw[:4])
}

// ErrorCode maps a codec error to a short, stable code that never contains
// message content (unlike err.Error(), which may quote a few input bytes).
// The second result is the field number for field-level errors, else 0.
func ErrorCode(err error) (code string, field int) {
	var fe *FieldError
	if errors.As(err, &fe) {
		field = fe.Field
	}
	switch {
	case err == nil:
		return "", 0
	case errors.Is(err, ErrShortMessage):
		code = "short_message"
	case errors.Is(err, ErrInvalidMTI):
		code = "invalid_mti"
	case errors.Is(err, ErrUnknownField):
		code = "unknown_field"
	case errors.Is(err, ErrLength):
		code = "invalid_length"
	case errors.Is(err, ErrCharset):
		code = "invalid_charset"
	case errors.Is(err, ErrTruncated):
		code = "truncated"
	case errors.Is(err, ErrTrailingBytes):
		code = "trailing_bytes"
	case errors.Is(err, ErrEmptySecondary):
		code = "empty_secondary_bitmap"
	case errors.Is(err, ErrNoFields):
		code = "no_fields"
	default:
		code = "decode_error"
	}
	return code, field
}
