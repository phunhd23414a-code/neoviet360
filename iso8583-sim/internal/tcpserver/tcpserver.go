// Package tcpserver serves ISO 8583 over TCP with a 2-byte big-endian length
// header in front of every message (the common "2-byte binary length" framing).
package tcpserver

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"sync"
	"time"

	"github.com/phunhd23414a-code/neoviet360/iso8583-sim/iso8583"
	"github.com/phunhd23414a-code/neoviet360/iso8583-sim/issuer"
)

// DefaultMaxFrame is the largest message body accepted.
const DefaultMaxFrame = 4096

// ErrFrameTooLarge is returned when a length header exceeds the limit.
var ErrFrameTooLarge = errors.New("tcpserver: frame too large")

// ReadFrame reads one length-prefixed message.
func ReadFrame(r io.Reader, maxLen int) ([]byte, error) {
	var hdr [2]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return nil, err
	}
	n := int(binary.BigEndian.Uint16(hdr[:]))
	if n == 0 || n > maxLen {
		return nil, fmt.Errorf("%w: %d bytes", ErrFrameTooLarge, n)
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(r, buf); err != nil {
		return nil, err
	}
	return buf, nil
}

// WriteFrame writes one length-prefixed message.
func WriteFrame(w io.Writer, msg []byte) error {
	if len(msg) == 0 || len(msg) > 0xFFFF {
		return fmt.Errorf("%w: %d bytes", ErrFrameTooLarge, len(msg))
	}
	buf := make([]byte, 2+len(msg))
	binary.BigEndian.PutUint16(buf, uint16(len(msg)))
	copy(buf[2:], msg)
	_, err := w.Write(buf)
	return err
}

// Server answers framed ISO 8583 requests using an issuer.
type Server struct {
	Issuer      *issuer.Issuer
	Logger      *slog.Logger
	IdleTimeout time.Duration // per-read deadline; default 60s
	MaxFrame    int           // default DefaultMaxFrame
}

func (s *Server) logger() *slog.Logger {
	if s.Logger != nil {
		return s.Logger
	}
	return slog.Default()
}

// Serve accepts connections until ctx is cancelled or the listener fails.
func (s *Server) Serve(ctx context.Context, ln net.Listener) error {
	var wg sync.WaitGroup
	var mu sync.Mutex
	conns := make(map[net.Conn]struct{})
	closing := false // set under mu once shutdown has closed the tracked conns
	go func() {
		<-ctx.Done()
		_ = ln.Close()
		mu.Lock()
		closing = true
		for c := range conns {
			_ = c.Close()
		}
		mu.Unlock()
	}()
	defer wg.Wait()
	for {
		c, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		mu.Lock()
		if closing {
			// Accepted after shutdown already closed every tracked conn: nobody
			// would close this one, and wg.Wait would block until its idle
			// timeout. Drop it; the next Accept fails on the closed listener.
			mu.Unlock()
			_ = c.Close()
			continue
		}
		conns[c] = struct{}{}
		mu.Unlock()
		wg.Add(1)
		go func() {
			defer wg.Done()
			s.serveConn(c)
			mu.Lock()
			delete(conns, c)
			mu.Unlock()
		}()
	}
}

func (s *Server) serveConn(c net.Conn) {
	defer c.Close()
	idle := s.IdleTimeout
	if idle <= 0 {
		idle = 60 * time.Second
	}
	maxFrame := s.MaxFrame
	if maxFrame <= 0 {
		maxFrame = DefaultMaxFrame
	}
	log := s.logger().With("channel", "tcp", "remote", c.RemoteAddr().String())
	for {
		_ = c.SetReadDeadline(time.Now().Add(idle))
		raw, err := ReadFrame(c, maxFrame)
		if err != nil {
			if !errors.Is(err, io.EOF) {
				log.Info("connection closed", "reason", err.Error())
			}
			return
		}
		req, err := iso8583.Unpack(raw)
		if err != nil {
			// Malformed: nothing in it is validated, so log only its length, the
			// MTI when it is four digits, and a content-free error code. Never
			// raw or partially masked bytes, never err.Error().
			code, field := iso8583.ErrorCode(err)
			log.Warn("rejecting malformed message",
				"len", len(raw), "mti", iso8583.SafeMTI(raw), "err_code", code, "field", field)
			return
		}
		resp, err := s.process(req, raw, log)
		if err != nil {
			// Unsupported MTI (or an internal packing failure): we cannot build a
			// trustworthy response, so drop the link. The message itself parsed,
			// but its content is still not logged.
			log.Warn("rejecting message", "len", len(raw), "mti", req.MTI, "err_code", rejectCode(err))
			return
		}
		_ = c.SetWriteDeadline(time.Now().Add(idle))
		if err := WriteFrame(c, resp); err != nil {
			log.Info("write failed", "err", err.Error())
			return
		}
	}
}

func rejectCode(err error) string {
	if errors.Is(err, issuer.ErrUnsupportedMTI) {
		return "unsupported_mti"
	}
	return "internal_error"
}

func (s *Server) process(req *iso8583.Message, raw []byte, log *slog.Logger) ([]byte, error) {
	resp, err := s.Issuer.Handle(req)
	if err != nil {
		return nil, err
	}
	out, err := resp.Pack()
	if err != nil {
		return nil, err
	}
	log.Info("iso8583 exchange",
		"req_mti", req.MTI,
		"resp_mti", resp.MTI,
		"pan", iso8583.MaskPAN(req.Fields[2]),
		"stan", req.Fields[11],
		"rrn", req.Fields[37],
		"amount_minor", req.Fields[4],
		"rc", resp.Fields[39],
		"request_hex", iso8583.MaskedHex(raw),
	)
	return out, nil
}
