package iso8583

import (
	"errors"
	"fmt"
	"sort"
	"strconv"
)

// Sentinel errors. Field-level problems are wrapped in *FieldError.
var (
	ErrShortMessage   = errors.New("iso8583: message too short")
	ErrInvalidMTI     = errors.New("iso8583: invalid MTI")
	ErrUnknownField   = errors.New("iso8583: unknown field")
	ErrLength         = errors.New("iso8583: invalid length")
	ErrCharset        = errors.New("iso8583: invalid character")
	ErrTruncated      = errors.New("iso8583: field data truncated")
	ErrTrailingBytes  = errors.New("iso8583: trailing bytes after last field")
	ErrEmptySecondary = errors.New("iso8583: secondary bitmap flagged but empty")
	ErrNoFields       = errors.New("iso8583: message has no data fields")
)

// FieldError reports a problem with a specific field.
type FieldError struct {
	Field int
	Err   error
}

func (e *FieldError) Error() string { return fmt.Sprintf("field %d: %v", e.Field, e.Err) }
func (e *FieldError) Unwrap() error { return e.Err }

// Message is an ISO 8583 message: an MTI plus data elements keyed by number.
type Message struct {
	MTI    string
	Fields map[int]string
}

// NewMessage returns an empty message with the given MTI.
func NewMessage(mti string) *Message {
	return &Message{MTI: mti, Fields: make(map[int]string)}
}

// Set stores a field value after validating it against its spec.
func (m *Message) Set(n int, v string) error {
	spec, ok := Specs[n]
	if !ok {
		return &FieldError{Field: n, Err: ErrUnknownField}
	}
	if err := spec.Validate(v); err != nil {
		return err
	}
	if m.Fields == nil {
		m.Fields = make(map[int]string)
	}
	m.Fields[n] = v
	return nil
}

// Get returns a field value and whether it is present.
func (m *Message) Get(n int) (string, bool) {
	v, ok := m.Fields[n]
	return v, ok
}

// Numbers returns the present field numbers in ascending order.
func (m *Message) Numbers() []int {
	out := make([]int, 0, len(m.Fields))
	for n := range m.Fields {
		out = append(out, n)
	}
	sort.Ints(out)
	return out
}

// Clone returns a deep copy.
func (m *Message) Clone() *Message {
	c := &Message{MTI: m.MTI, Fields: make(map[int]string, len(m.Fields))}
	for k, v := range m.Fields {
		c.Fields[k] = v
	}
	return c
}

func validateMTI(mti string) error {
	if len(mti) != 4 {
		return fmt.Errorf("%w: length %d", ErrInvalidMTI, len(mti))
	}
	for i := 0; i < 4; i++ {
		if mti[i] < '0' || mti[i] > '9' {
			return fmt.Errorf("%w: %q", ErrInvalidMTI, mti)
		}
	}
	return nil
}

// Pack encodes the message. A secondary bitmap is emitted only when a field
// above 64 is present.
func (m *Message) Pack() ([]byte, error) {
	if err := validateMTI(m.MTI); err != nil {
		return nil, err
	}
	nums := m.Numbers()
	if len(nums) == 0 {
		return nil, ErrNoFields
	}
	secondary := false
	for _, n := range nums {
		if n < 2 || n > 128 || n == 65 {
			return nil, &FieldError{Field: n, Err: ErrUnknownField}
		}
		if _, ok := Specs[n]; !ok {
			return nil, &FieldError{Field: n, Err: ErrUnknownField}
		}
		if n > 64 {
			secondary = true
		}
	}
	bitmapLen := 8
	if secondary {
		bitmapLen = 16
	}
	bitmap := make([]byte, bitmapLen)
	if secondary {
		bitmap[0] |= 0x80 // bit 1: secondary bitmap present
	}
	out := make([]byte, 0, 4+bitmapLen+128)
	out = append(out, m.MTI...)
	body := make([]byte, 0, 128)
	for _, n := range nums {
		spec := Specs[n]
		v := m.Fields[n]
		if err := spec.Validate(v); err != nil {
			return nil, err
		}
		bitmap[(n-1)/8] |= 0x80 >> uint((n-1)%8)
		if spec.Length == LLVAR {
			body = append(body, fmt.Sprintf("%02d", len(v))...)
		}
		body = append(body, v...)
	}
	out = append(out, bitmap...)
	out = append(out, body...)
	return out, nil
}

// span is the byte range of a field's value (excluding any length prefix).
type span struct{ start, end int }

// Unpack decodes a message, rejecting unknown fields, bad lengths, bad
// characters, truncated data and trailing bytes.
func Unpack(b []byte) (*Message, error) {
	m, _, err := unpack(b)
	return m, err
}

func unpack(b []byte) (*Message, map[int]span, error) {
	if len(b) < 4+8 {
		return nil, nil, fmt.Errorf("%w: %d bytes", ErrShortMessage, len(b))
	}
	mti := string(b[:4])
	if err := validateMTI(mti); err != nil {
		return nil, nil, err
	}
	pos := 4
	bitmap := b[pos : pos+8]
	pos += 8
	if bitmap[0]&0x80 != 0 {
		if len(b) < pos+8 {
			return nil, nil, fmt.Errorf("%w: secondary bitmap missing", ErrShortMessage)
		}
		full := make([]byte, 16)
		copy(full, bitmap)
		copy(full[8:], b[pos:pos+8])
		bitmap = full
		pos += 8
		empty := true
		for _, x := range bitmap[8:] {
			if x != 0 {
				empty = false
				break
			}
		}
		if empty {
			return nil, nil, ErrEmptySecondary
		}
	}
	m := NewMessage(mti)
	spans := make(map[int]span)
	maxField := len(bitmap) * 8
	for n := 2; n <= maxField; n++ {
		if bitmap[(n-1)/8]&(0x80>>uint((n-1)%8)) == 0 {
			continue
		}
		spec, ok := Specs[n]
		if !ok {
			return nil, nil, &FieldError{Field: n, Err: ErrUnknownField}
		}
		length := spec.MaxLen
		if spec.Length == LLVAR {
			if len(b) < pos+2 {
				return nil, nil, &FieldError{Field: n, Err: fmt.Errorf("%w: length prefix", ErrTruncated)}
			}
			prefix := string(b[pos : pos+2])
			if prefix[0] < '0' || prefix[0] > '9' || prefix[1] < '0' || prefix[1] > '9' {
				return nil, nil, &FieldError{Field: n, Err: fmt.Errorf("%w: non-numeric length prefix %q", ErrLength, prefix)}
			}
			l, _ := strconv.Atoi(prefix)
			if l < spec.MinLen || l > spec.MaxLen {
				return nil, nil, &FieldError{Field: n, Err: fmt.Errorf("%w: got %d, want %d..%d", ErrLength, l, spec.MinLen, spec.MaxLen)}
			}
			length = l
			pos += 2
		}
		if len(b) < pos+length {
			return nil, nil, &FieldError{Field: n, Err: fmt.Errorf("%w: need %d bytes, have %d", ErrTruncated, length, len(b)-pos)}
		}
		v := string(b[pos : pos+length])
		if err := spec.Validate(v); err != nil {
			return nil, nil, err
		}
		m.Fields[n] = v
		spans[n] = span{pos, pos + length}
		pos += length
	}
	if len(m.Fields) == 0 {
		return nil, nil, ErrNoFields
	}
	if pos != len(b) {
		return nil, nil, fmt.Errorf("%w: %d", ErrTrailingBytes, len(b)-pos)
	}
	return m, spans, nil
}
