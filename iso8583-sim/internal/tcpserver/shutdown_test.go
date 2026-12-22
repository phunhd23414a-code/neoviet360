package tcpserver

import (
	"context"
	"io"
	"log/slog"
	"net"
	"sync"
	"testing"
	"time"

	"github.com/phunhd23414a-code/neoviet360/iso8583-sim/issuer"
)

// lateListener hands out one connection only after it has been closed (and a
// little later, so Serve's shutdown goroutine has finished closing the
// tracked conns), reproducing an Accept that wins the race with cancel.
type lateListener struct {
	closed   chan struct{}
	once     sync.Once
	mu       sync.Mutex
	served   bool
	peer     net.Conn
	accepted net.Conn
}

func newLateListener() *lateListener { return &lateListener{closed: make(chan struct{})} }

func (l *lateListener) Accept() (net.Conn, error) {
	l.mu.Lock()
	if l.served {
		l.mu.Unlock()
		<-l.closed
		return nil, net.ErrClosed
	}
	l.served = true
	l.mu.Unlock()
	<-l.closed
	time.Sleep(50 * time.Millisecond)
	server, client := net.Pipe()
	l.mu.Lock()
	l.peer, l.accepted = client, server
	l.mu.Unlock()
	return server, nil
}

func (l *lateListener) Close() error {
	l.once.Do(func() { close(l.closed) })
	return nil
}

func (l *lateListener) Addr() net.Addr { return &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)} }

func TestServeShutdownClosesConnAcceptedDuringCancel(t *testing.T) {
	s := &Server{
		Issuer:      issuer.New(issuer.Config{}),
		Logger:      slog.New(slog.NewTextHandler(io.Discard, nil)),
		IdleTimeout: time.Minute, // a leaked conn would block Serve this long
	}
	ln := newLateListener()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- s.Serve(ctx, ln) }()
	time.Sleep(10 * time.Millisecond)
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Serve: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Serve did not return: a conn accepted during shutdown was left open")
	}
	ln.mu.Lock()
	peer := ln.peer
	ln.mu.Unlock()
	if peer == nil {
		t.Fatal("listener never handed out the late conn")
	}
	_ = peer.SetReadDeadline(time.Now().Add(time.Second))
	if _, err := peer.Read(make([]byte, 1)); err != io.EOF {
		t.Fatalf("late conn not closed by server: read err %v", err)
	}
}

// TestServeShutdownUnderLoad cancels while clients keep dialing a real listener.
func TestServeShutdownUnderLoad(t *testing.T) {
	s := &Server{
		Issuer:      issuer.New(issuer.Config{}),
		Logger:      slog.New(slog.NewTextHandler(io.Discard, nil)),
		IdleTimeout: time.Minute,
	}
	tl, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- s.Serve(ctx, tl) }()
	stop := make(chan struct{})
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-stop:
					return
				default:
				}
				c, err := net.Dial("tcp", tl.Addr().String())
				if err != nil {
					time.Sleep(time.Millisecond)
					continue
				}
				defer c.Close() // held open until the test ends
			}
		}()
	}
	time.Sleep(30 * time.Millisecond)
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Serve: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Serve did not return after cancel")
	}
	close(stop)
	wg.Wait()
}
