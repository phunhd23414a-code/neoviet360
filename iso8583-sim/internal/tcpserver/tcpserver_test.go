package tcpserver

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/phunhd23414a-code/neoviet360/iso8583-sim/iso8583"
	"github.com/phunhd23414a-code/neoviet360/iso8583-sim/issuer"
)

func TestFraming(t *testing.T) {
	var buf bytes.Buffer
	if err := WriteFrame(&buf, []byte("hello")); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(buf.Bytes()[:2], []byte{0x00, 0x05}) {
		t.Fatalf("header % x", buf.Bytes()[:2])
	}
	got, err := ReadFrame(&buf, 100)
	if err != nil || string(got) != "hello" {
		t.Fatalf("%q %v", got, err)
	}
	if _, err := ReadFrame(bytes.NewReader([]byte{0x10, 0x00}), 100); !errors.Is(err, ErrFrameTooLarge) {
		t.Fatalf("oversize: %v", err)
	}
	if _, err := ReadFrame(bytes.NewReader([]byte{0x00, 0x05, 'a'}), 100); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("truncated: %v", err)
	}
}

func TestServeAuthorization(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var logs bytes.Buffer
	iss := issuer.New(issuer.Config{Now: func() time.Time { return time.Date(2026, 12, 22, 0, 0, 0, 0, time.UTC) }})
	s := &Server{Issuer: iss, Logger: slog.New(slog.NewJSONHandler(&logs, nil)), IdleTimeout: 5 * time.Second}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- s.Serve(ctx, ln) }()

	c, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	req := iso8583.NewMessage("0100")
	req.Fields = map[int]string{
		2: "4111111111111111", 3: "000000", 4: "000000010000", 7: "1222000000", 11: "000001",
		14: "2912", 37: "TCP000000001", 41: "TERM0001", 42: "NEOVIET-MERCH01", 49: "704",
	}
	raw, _ := req.Pack()
	for i := 0; i < 2; i++ { // two messages on one connection
		if err := WriteFrame(c, raw); err != nil {
			t.Fatal(err)
		}
		respRaw, err := ReadFrame(c, DefaultMaxFrame)
		if err != nil {
			t.Fatal(err)
		}
		resp, err := iso8583.Unpack(respRaw)
		if err != nil {
			t.Fatal(err)
		}
		if resp.MTI != "0110" || resp.Fields[39] != "00" {
			t.Fatalf("resp %v", resp)
		}
	}
	// Garbage closes the connection rather than crashing the server.
	_ = WriteFrame(c, []byte("garbage-4111111111111111"))
	_ = c.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, err := ReadFrame(c, DefaultMaxFrame); err == nil {
		t.Fatal("expected connection close after garbage")
	}
	c.Close()

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("server did not stop")
	}
	if strings.Contains(logs.String(), "4111111111111111") {
		t.Fatalf("unmasked PAN in logs: %s", logs.String())
	}
	if _, held, _ := iss.CardSnapshot("4111111111111111"); held != 10000 {
		t.Fatalf("held %d (idempotent resend over TCP)", held)
	}
}
