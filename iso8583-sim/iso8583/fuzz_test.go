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
		masked := MaskPANBytes(data)
		if len(masked) != len(data) {
			t.Fatalf("mask changed length %d -> %d", len(data), len(masked))
		}
		if err != nil {
			// Nothing beyond a 4-digit MTI of an unparseable message may survive.
			for i, c := range masked {
				if i < 4 && SafeMTI(data) != "" {
					continue
				}
				if c != '*' {
					t.Fatalf("unmasked byte %d in malformed message: %q", i, masked)
				}
			}
			if code, _ := ErrorCode(err); code == "" {
				t.Fatalf("no error code for %v", err)
			}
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
