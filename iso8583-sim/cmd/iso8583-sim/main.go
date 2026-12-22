// Command iso8583-sim runs a simulated card network: an ISO 8583 TCP endpoint
// (2-byte length framing) and an HTTP/JSON gateway, both backed by the same
// in-memory test issuer.
//
// Configuration (flags override environment):
//
//	PORT               HTTP port (default 8080)
//	ISO_TCP_ADDR       TCP listen address (default ":8583"; "off" disables)
//	ISSUER_CHAOS_RATE  probability of answering 91 (default 0)
//	ISSUER_SEED        chaos RNG seed (default: current time)
//	ISSUER_RECORD_TTL  how long auth records / tombstones are kept (default 24h)
//	ISSUER_MAX_RECORDS cap on auth records + tombstones (default 100000)
//	ISO_SIM_TOKEN      optional shared secret: when set, /authorize, /reverse
//	                   and /status require "Authorization: Bearer <token>"
//	                   (environment only, never a flag, so it stays out of ps)
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/phunhd23414a-code/neoviet360/iso8583-sim/internal/gateway"
	"github.com/phunhd23414a-code/neoviet360/iso8583-sim/internal/tcpserver"
	"github.com/phunhd23414a-code/neoviet360/iso8583-sim/issuer"
)

func envOr(key, def string) string {
	if v, ok := os.LookupEnv(key); ok {
		return v
	}
	return def
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "iso8583-sim:", err)
		os.Exit(1)
	}
}

func run() error {
	defaultSeed := strconv.FormatUint(uint64(time.Now().UnixNano()), 10)
	httpAddr := flag.String("http-addr", ":"+envOr("PORT", "8080"), "HTTP gateway listen address")
	tcpAddr := flag.String("tcp-addr", envOr("ISO_TCP_ADDR", ":8583"), `ISO 8583 TCP listen address ("off" disables)`)
	chaosStr := flag.String("chaos-rate", envOr("ISSUER_CHAOS_RATE", "0"), "probability [0,1] of answering 91")
	seedStr := flag.String("seed", envOr("ISSUER_SEED", defaultSeed), "chaos RNG seed")
	ttlStr := flag.String("record-ttl", envOr("ISSUER_RECORD_TTL", issuer.DefaultRecordTTL.String()), "how long authorization records and tombstones are kept")
	maxStr := flag.String("max-records", envOr("ISSUER_MAX_RECORDS", strconv.Itoa(issuer.DefaultMaxRecords)), "cap on authorization records + tombstones")
	flag.Parse()

	chaos, err := strconv.ParseFloat(*chaosStr, 64)
	if err != nil || chaos < 0 || chaos > 1 {
		return fmt.Errorf("invalid chaos rate %q", *chaosStr)
	}
	seed, err := strconv.ParseUint(*seedStr, 10, 64)
	if err != nil {
		return fmt.Errorf("invalid seed %q", *seedStr)
	}
	ttl, err := time.ParseDuration(*ttlStr)
	if err != nil || ttl <= 0 {
		return fmt.Errorf("invalid record TTL %q", *ttlStr)
	}
	maxRecords, err := strconv.Atoi(*maxStr)
	if err != nil || maxRecords <= 0 {
		return fmt.Errorf("invalid max records %q", *maxStr)
	}
	token := os.Getenv("ISO_SIM_TOKEN")

	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	slog.SetDefault(logger)
	iss := issuer.New(issuer.Config{ChaosRate: chaos, Seed: seed, RecordTTL: ttl, MaxRecords: maxRecords})

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	errc := make(chan error, 2)
	if *tcpAddr != "" && *tcpAddr != "off" {
		ln, err := net.Listen("tcp", *tcpAddr)
		if err != nil {
			return fmt.Errorf("tcp listen: %w", err)
		}
		logger.Info("iso8583 tcp listening", "addr", ln.Addr().String())
		ts := &tcpserver.Server{Issuer: iss, Logger: logger}
		go func() { errc <- ts.Serve(ctx, ln) }()
	}

	gw := &gateway.Gateway{Issuer: iss, Logger: logger, Token: token}
	srv := &http.Server{
		Addr:              *httpAddr,
		Handler:           gw.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}
	go func() {
		logger.Info("http gateway listening", "addr", *httpAddr, "chaos_rate", chaos,
			"token_required", token != "", "record_ttl", ttl.String(), "max_records", maxRecords)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errc <- fmt.Errorf("http: %w", err)
		}
	}()

	select {
	case <-ctx.Done():
	case err := <-errc:
		if err != nil {
			stop()
			return err
		}
	}
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return srv.Shutdown(shutdownCtx)
}
