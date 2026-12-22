package iso8583

import (
	"bytes"
	"testing"
)

func FuzzUnpack(f *testing.F) {
	if b, err := fullAuth().Pack(); err == nil {
		f.Add(b)
	}
	if b, err := allFields().Pack(); err == nil {
		f.Add(b)
	}
	f.Add([]byte("0800"))
	f.Add(append([]byte("0100"), 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF))
	f.Fuzz(func(t *testing.T, data []byte) {
		m, err := Unpack(data)
		_ = MaskPANBytes(data)
		if err != nil {
			return
		}
		// Anything we accept must re-encode to exactly the same bytes.
		out, err := m.Pack()
		if err != nil {
			t.Fatalf("accepted message does not repack: %v", err)
		}
		if !bytes.Equal(out, data) {
			t.Fatalf("repack mismatch:\n in %x\nout %x", data, out)
		}
	})
}
