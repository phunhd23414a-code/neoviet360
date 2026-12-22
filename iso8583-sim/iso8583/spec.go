// Package iso8583 implements a small, strict codec for ASCII ISO 8583:1987-style
// messages: a 4-digit ASCII MTI, an 8-byte binary primary bitmap, an optional
// 8-byte binary secondary bitmap, and ASCII field data.
//
// Only the fields listed in Specs are understood. Any other field present in a
// bitmap or set on a Message is an error. The codec never panics on input; every
// problem is reported as an error.
package iso8583

import "fmt"

// Charset is the allowed character class for a field.
type Charset int

const (
	// Numeric allows ASCII digits 0-9 ("n").
	Numeric Charset = iota
	// Alnum allows ASCII letters and digits ("an").
	Alnum
	// AlnumSpecial allows printable ASCII 0x20-0x7E ("ans").
	AlnumSpecial
)

func (c Charset) String() string {
	switch c {
	case Numeric:
		return "n"
	case Alnum:
		return "an"
	case AlnumSpecial:
		return "ans"
	default:
		return fmt.Sprintf("Charset(%d)", int(c))
	}
}

// LengthType says how a field's length is encoded.
type LengthType int

const (
	// Fixed fields always have exactly MaxLen characters.
	Fixed LengthType = iota
	// LLVAR fields carry a 2-digit ASCII length prefix, MinLen..MaxLen.
	LLVAR
)

// FieldSpec describes one data element.
type FieldSpec struct {
	Number  int
	Name    string
	Charset Charset
	Length  LengthType
	MinLen  int // LLVAR only
	MaxLen  int // fixed length, or LLVAR maximum
}

// Specs is the set of supported data elements, keyed by field number.
// Fields 70 and 90 live in the secondary bitmap and are used for network
// management (0800) and reversals (0400) respectively.
var Specs = map[int]FieldSpec{
	2:  {2, "Primary account number", Numeric, LLVAR, 12, 19},
	3:  {3, "Processing code", Numeric, Fixed, 0, 6},
	4:  {4, "Amount, transaction (minor units)", Numeric, Fixed, 0, 12},
	7:  {7, "Transmission date & time (MMDDhhmmss, UTC)", Numeric, Fixed, 0, 10},
	11: {11, "System trace audit number (STAN)", Numeric, Fixed, 0, 6},
	12: {12, "Local transaction time (hhmmss)", Numeric, Fixed, 0, 6},
	13: {13, "Local transaction date (MMDD)", Numeric, Fixed, 0, 4},
	14: {14, "Expiration date (YYMM)", Numeric, Fixed, 0, 4},
	22: {22, "POS entry mode", Numeric, Fixed, 0, 3},
	37: {37, "Retrieval reference number (RRN)", Alnum, Fixed, 0, 12},
	38: {38, "Authorization identification response", Alnum, Fixed, 0, 6},
	39: {39, "Response code", Alnum, Fixed, 0, 2},
	41: {41, "Card acceptor terminal identification", AlnumSpecial, Fixed, 0, 8},
	42: {42, "Card acceptor identification code", AlnumSpecial, Fixed, 0, 15},
	49: {49, "Currency code, transaction (ISO 4217 numeric)", Numeric, Fixed, 0, 3},
	70: {70, "Network management information code", Numeric, Fixed, 0, 3},
	90: {90, "Original data elements", Numeric, Fixed, 0, 42},
}

// CurrencyVND is the ISO 4217 numeric code for Vietnamese dong.
const CurrencyVND = "704"

func validChar(c Charset, b byte) bool {
	switch c {
	case Numeric:
		return b >= '0' && b <= '9'
	case Alnum:
		return (b >= '0' && b <= '9') || (b >= 'A' && b <= 'Z') || (b >= 'a' && b <= 'z')
	case AlnumSpecial:
		return b >= 0x20 && b <= 0x7E
	}
	return false
}

// Validate checks a value against the spec (length and charset).
func (s FieldSpec) Validate(v string) error {
	n := len(v)
	switch s.Length {
	case Fixed:
		if n != s.MaxLen {
			return &FieldError{Field: s.Number, Err: fmt.Errorf("%w: got %d, want exactly %d", ErrLength, n, s.MaxLen)}
		}
	case LLVAR:
		if n < s.MinLen || n > s.MaxLen {
			return &FieldError{Field: s.Number, Err: fmt.Errorf("%w: got %d, want %d..%d", ErrLength, n, s.MinLen, s.MaxLen)}
		}
	}
	for i := 0; i < n; i++ {
		if !validChar(s.Charset, v[i]) {
			return &FieldError{Field: s.Number, Err: fmt.Errorf("%w: byte 0x%02X at position %d not allowed in %s", ErrCharset, v[i], i, s.Charset)}
		}
	}
	return nil
}
