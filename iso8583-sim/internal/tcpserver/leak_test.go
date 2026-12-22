package tcpserver

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/phunhd23414a-code/neoviet360/iso8583-sim/iso8583"
	"github.com/phunhd23414a-code/neoviet360/iso8583-sim/issuer"
)

func panRuns(pan string) []string {
	var out []string
	for l := 12; l <= len(pan); l++ {
		for i := 0; i+l <= len(pan); i++ {
			sub := pan[i : i+l]
			out = append(out, sub, iso8583.Hex([]byte(sub)))
		}
	}
	return out
}

// syncBuffer lets the test read logs written by server goroutines.
type syncBuffer struct {
	mu  chan struct{}
	buf bytes.Buffer
}

func newSyncBuffer() *syncBuffer { return &syncBuffer{mu: make(chan struct{}, 1)} }
func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu <- struct{}{}
	defer func() { <-b.mu }()
	return b.buf.Write(p)
}
func (b *syncBuffer) Reset() {
	b.mu <- struct{}{}
	defer func() { <-b.mu }()
	b.buf.Reset()
}
func (b *syncBuffer) String() string {
	b.mu <- struct{}{}
	defer func() { <-b.mu }()
	return b.buf.String()
}

// TestMalformedMessagesNeverLogPAN sends unparseable frames that carry a PAN
// (including a bare 12-digit PAN, which fills exactly MTI + primary bitmap)
// and checks that neither the logs nor the wire answer contain any run of
// >= 12 consecutive PAN digits, in clear or hex.
func TestMalformedMessagesNeverLogPAN(t *testing.T) {
	logs := newSyncBuffer()
	iss := issuer.New(issuer.Config{Now: func() time.Time { return time.Date(2026, 12, 22, 0, 0, 0, 0, time.UTC) }})
	s := &Server{Issuer: iss, Logger: slog.New(slog.NewJSONHandler(logs, nil)), IdleTimeout: 5 * time.Second}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- s.Serve(ctx, ln) }()

	for _, pan := range []string{"123456789012", "4111111111111111"} {
		good := iso8583.NewMessage("0100")
		good.Fields = map[int]string{
			2: pan, 3: "000000", 4: "000000010000", 7: "1222000000", 11: "000001",
			14: "2912", 37: "TCP000000009", 41: "TERM0001", 42: "NEOVIET-MERCH01", 49: "704",
		}
		goodRaw, err := good.Pack()
		if err != nil {
			t.Fatal(err)
		}
		cut := bytes.Index(goodRaw, []byte(pan)) + len(pan)
		unsupported := good.Clone()
		unsupported.MTI = "0200"
		unsupportedRaw, _ := unsupported.Pack()
		frames := map[string][]byte{
			"bare PAN":        []byte(pan),
			"garbage":         []byte("garbage-" + pan),
			"trailing":        append(append([]byte{}, goodRaw...), '9'),
			"truncated":       goodRaw[:cut],
			"PAN as bitmap":   append([]byte("0100"), pan...),
			"bad MTI":         append([]byte("X100"), goodRaw[4:]...),
			"unsupported MTI": unsupportedRaw,
		}
		for name, frame := range frames {
			c, err := net.Dial("tcp", ln.Addr().String())
			if err != nil {
				t.Fatal(err)
			}
			if err := WriteFrame(c, frame); err != nil {
				t.Fatal(err)
			}
			_ = c.SetReadDeadline(time.Now().Add(2 * time.Second))
			var got bytes.Buffer
			_, _ = got.ReadFrom(c) // server answers nothing and closes
			c.Close()
			if got.Len() != 0 {
				t.Fatalf("%s: server answered %q", name, got.Bytes())
			}
		}
		// Wait for every rejection to be logged.
		deadline := time.Now().Add(3 * time.Second)
		for strings.Count(logs.String(), "rejecting") < len(frames) && time.Now().Before(deadline) {
			time.Sleep(10 * time.Millisecond)
		}
		out := logs.String()
		if n := strings.Count(out, "rejecting"); n < len(frames) {
			t.Fatalf("expected %d rejection logs, got %d:\n%s", len(frames), n, out)
		}
		for _, r := range panRuns(pan) {
			if strings.Contains(out, r) {
				t.Fatalf("logs leak PAN run %q:\n%s", r, out)
			}
		}
		checkRejectCodes(t, out)
		if strings.Contains(out, "request_hex") {
			t.Fatalf("malformed messages must not be hex-logged:\n%s", out)
		}
		logs.Reset()
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestMalformedLogShape(t *testing.T) {
	logs := newSyncBuffer()
	s := &Server{Issuer: issuer.New(issuer.Config{}), Logger: slog.New(slog.NewJSONHandler(logs, nil)), IdleTimeout: 2 * time.Second}
	client, server := net.Pipe()
	go s.serveConn(server)
	_ = WriteFrame(client, []byte("0100"+"41111111"+"1111"))
	_ = client.SetReadDeadline(time.Now().Add(2 * time.Second))
	var b [1]byte
	_, _ = client.Read(b[:])
	client.Close()
	deadline := time.Now().Add(2 * time.Second)
	for !strings.Contains(logs.String(), "rejecting") && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	var rec map[string]any
	line := strings.TrimSpace(strings.SplitN(logs.String(), "\n", 2)[0])
	if err := json.Unmarshal([]byte(line), &rec); err != nil {
		t.Fatalf("log %q: %v", line, err)
	}
	// Bitmap "41111111" flags field 3 (n6) first, and only 4 bytes follow.
	if rec["mti"] != "0100" || rec["len"] != float64(16) {
		t.Fatalf("log record %v", rec)
	}
	if code, ok := rec["err_code"].(string); !ok || code != "truncated" {
		t.Fatalf("err_code = %#v, want \"truncated\" (record %v)", rec["err_code"], rec)
	}
	if rec["field"] != float64(3) {
		t.Fatalf("field = %#v, want 3 (record %v)", rec["field"], rec)
	}
	for k := range rec {
		switch k {
		case "time", "level", "msg", "channel", "remote", "len", "mti", "err_code", "field":
		default:
			t.Fatalf("unexpected log attribute %q in %v", k, rec)
		}
	}
}

// knownRejectCodes are the only err_code values a rejection log may carry.
var knownRejectCodes = map[string]bool{
	"short_message": true, "invalid_mti": true, "unknown_field": true,
	"invalid_length": true, "invalid_charset": true, "truncated": true,
	"trailing_bytes": true, "empty_secondary_bitmap": true, "no_fields": true,
	"decode_error": true, "unsupported_mti": true,
}

// checkRejectCodes requires every rejection log line to carry a known,
// content-free err_code string.
func checkRejectCodes(t *testing.T, logs string) {
	t.Helper()
	for _, line := range strings.Split(strings.TrimSpace(logs), "\n") {
		if !strings.Contains(line, "rejecting") {
			continue
		}
		var rec map[string]any
		if err := json.Unmarshal([]byte(line), &rec); err != nil {
			t.Fatalf("log %q: %v", line, err)
		}
		code, ok := rec["err_code"].(string)
		if !ok || !knownRejectCodes[code] {
			t.Fatalf("rejection log has err_code %#v, want a known code: %s", rec["err_code"], line)
		}
	}
}
