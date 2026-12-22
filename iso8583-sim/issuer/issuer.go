// Package issuer is an in-memory card issuer used to answer ISO 8583
// authorization (0100), reversal (0400) and network management (0800)
// requests. It only knows documented TEST card numbers; it is a simulator,
// not a payment system.
package issuer

import (
	"errors"
	"fmt"
	"math/rand/v2"
	"strconv"
	"sync"
	"time"

	"github.com/phunhd23414a-code/neoviet360/iso8583-sim/iso8583"
)

// Response codes (field 39).
const (
	RCApproved          = "00"
	RCDoNotHonour       = "05"
	RCInvalidTxn        = "12"
	RCInvalidAmount     = "13"
	RCInvalidCard       = "14"
	RCNoOriginal        = "25"
	RCFormatError       = "30"
	RCInsufficientFunds = "51"
	RCExpiredCard       = "54"
	RCExceedsLimit      = "61"
	RCIssuerUnavailable = "91"
	RCDuplicate         = "94"
)

// ResponseText gives a human description of a response code.
var ResponseText = map[string]string{
	RCApproved:          "Approved",
	RCDoNotHonour:       "Do not honour",
	RCInvalidTxn:        "Invalid transaction",
	RCInvalidAmount:     "Invalid amount",
	RCInvalidCard:       "Invalid card number",
	RCNoOriginal:        "Unable to locate original transaction",
	RCFormatError:       "Format error",
	RCInsufficientFunds: "Insufficient funds",
	RCExpiredCard:       "Expired card",
	RCExceedsLimit:      "Exceeds amount limit",
	RCIssuerUnavailable: "Issuer or switch inoperative",
	RCDuplicate:         "Duplicate transmission",
}

// ErrUnsupportedMTI is returned for message types the issuer does not handle.
var ErrUnsupportedMTI = errors.New("issuer: unsupported MTI")

// Card is a test card held by the simulated issuer.
type Card struct {
	PAN      string
	Expiry   string // YYMM, valid through the end of that month
	Balance  int64  // available funds, minor units (VND has no minor unit: 1 = 1 dong)
	TxnLimit int64  // per-transaction amount limit, minor units
	Blocked  bool
	Note     string
}

// TestCards returns the documented test cards. These are well-known public
// test numbers (Luhn-valid, never issued to real cardholders).
func TestCards() []Card {
	return []Card{
		{PAN: "4111111111111111", Expiry: "2912", Balance: 50_000_000, TxnLimit: 20_000_000, Note: "Visa test, healthy"},
		{PAN: "5555555555554444", Expiry: "2812", Balance: 1_000_000, TxnLimit: 5_000_000, Note: "Mastercard test, low balance"},
		{PAN: "4000000000000002", Expiry: "2912", Balance: 10_000_000, TxnLimit: 10_000_000, Blocked: true, Note: "Visa test, blocked"},
		{PAN: "4012888888881881", Expiry: "2401", Balance: 10_000_000, TxnLimit: 10_000_000, Note: "Visa test, expired 2024-01"},
	}
}

// Config configures an Issuer.
type Config struct {
	Cards     []Card           // defaults to TestCards() when nil
	ChaosRate float64          // probability [0,1] of answering 91
	Seed      uint64           // seed for the chaos RNG (deterministic)
	Now       func() time.Time // clock for expiry checks; defaults to time.Now
}

type cardState struct {
	Card
	held int64
}

func (c *cardState) available() int64 { return c.Balance - c.held }

type authRecord struct {
	fingerprint string
	stan        string
	pan         string
	amount      int64
	approved    bool
	reversed    bool
	response    *iso8583.Message
}

// Issuer is safe for concurrent use.
type Issuer struct {
	mu         sync.Mutex
	cards      map[string]*cardState
	auths      map[string]*authRecord // by RRN (field 37)
	tombstones map[string]bool        // RRNs reversed before the authorization arrived
	rng        *rand.Rand
	chaos      float64
	now        func() time.Time
	authSeq    uint64
}

// New builds an issuer.
func New(cfg Config) *Issuer {
	cards := cfg.Cards
	if cards == nil {
		cards = TestCards()
	}
	now := cfg.Now
	if now == nil {
		now = time.Now
	}
	chaos := cfg.ChaosRate
	if chaos < 0 {
		chaos = 0
	}
	if chaos > 1 {
		chaos = 1
	}
	is := &Issuer{
		cards:      make(map[string]*cardState, len(cards)),
		auths:      make(map[string]*authRecord),
		tombstones: make(map[string]bool),
		rng:        rand.New(rand.NewPCG(cfg.Seed, cfg.Seed^0x9E3779B97F4A7C15)),
		chaos:      chaos,
		now:        now,
	}
	for _, c := range cards {
		is.cards[c.PAN] = &cardState{Card: c}
	}
	return is
}

// CardSnapshot reports a card's balance and current holds (for tests/ops).
func (is *Issuer) CardSnapshot(pan string) (balance, held int64, ok bool) {
	is.mu.Lock()
	defer is.mu.Unlock()
	c, ok := is.cards[pan]
	if !ok {
		return 0, 0, false
	}
	return c.Balance, c.held, true
}

// Handle answers a request message. It returns an error only for MTIs it does
// not support; every business or format problem becomes a response code.
func (is *Issuer) Handle(req *iso8583.Message) (*iso8583.Message, error) {
	switch req.MTI {
	case "0100":
		return is.authorize(req), nil
	case "0400", "0401":
		return is.reverse(req), nil
	case "0800":
		return is.network(req), nil
	default:
		return nil, fmt.Errorf("%w: %q", ErrUnsupportedMTI, req.MTI)
	}
}

// ResponseMTI maps a request MTI to its response MTI (0100 -> 0110).
func ResponseMTI(mti string) string {
	if len(mti) != 4 {
		return mti
	}
	b := []byte(mti)
	if b[2] >= '0' && b[2] <= '8' {
		b[2]++
	}
	return string(b)
}

var echoFields = []int{2, 3, 4, 7, 11, 12, 13, 22, 37, 41, 42, 49, 70}

func respond(req *iso8583.Message, rc, authCode string) *iso8583.Message {
	resp := iso8583.NewMessage(ResponseMTI(req.MTI))
	for _, n := range echoFields {
		if v, ok := req.Fields[n]; ok {
			resp.Fields[n] = v
		}
	}
	resp.Fields[39] = rc
	if authCode != "" {
		resp.Fields[38] = authCode
	}
	return resp
}

func missing(req *iso8583.Message, fields ...int) bool {
	for _, n := range fields {
		if _, ok := req.Fields[n]; !ok {
			return true
		}
	}
	return false
}

func fingerprint(req *iso8583.Message) string {
	f := req.Fields
	return f[2] + "|" + f[3] + "|" + f[4] + "|" + f[11] + "|" + f[41] + "|" + f[42] + "|" + f[49]
}

func (is *Issuer) chaosHit() bool {
	return is.chaos > 0 && is.rng.Float64() < is.chaos
}

var authRequired = []int{2, 3, 4, 7, 11, 37, 41, 42, 49}

func (is *Issuer) authorize(req *iso8583.Message) *iso8583.Message {
	if missing(req, authRequired...) {
		return respond(req, RCFormatError, "")
	}
	is.mu.Lock()
	defer is.mu.Unlock()

	rrn := req.Fields[37]
	if rec, ok := is.auths[rrn]; ok {
		if rec.fingerprint == fingerprint(req) {
			return rec.response.Clone() // idempotent resend: same answer, no new hold
		}
		return respond(req, RCDuplicate, "") // same RRN, different content
	}
	if is.tombstones[rrn] {
		// A reversal for this RRN already arrived (acquirer timed out); a late
		// authorization must not place a hold the acquirer will never release.
		return respond(req, RCDuplicate, "")
	}
	if is.chaosHit() {
		return respond(req, RCIssuerUnavailable, "") // not stored: a retry may succeed
	}

	rc, amount, card := is.decide(req)
	rec := &authRecord{
		fingerprint: fingerprint(req),
		stan:        req.Fields[11],
		pan:         req.Fields[2],
		amount:      amount,
	}
	authCode := ""
	if rc == RCApproved {
		card.held += amount
		is.authSeq++
		authCode = fmt.Sprintf("A%05d", is.authSeq%100000)
		rec.approved = true
	}
	rec.response = respond(req, rc, authCode)
	is.auths[rrn] = rec
	return rec.response.Clone()
}

// decide applies the business rules in order. The card is non-nil only for 00.
func (is *Issuer) decide(req *iso8583.Message) (string, int64, *cardState) {
	if req.Fields[49] != iso8583.CurrencyVND {
		return RCInvalidTxn, 0, nil
	}
	amount, err := strconv.ParseInt(req.Fields[4], 10, 64)
	if err != nil || amount <= 0 {
		return RCInvalidAmount, 0, nil
	}
	pan := req.Fields[2]
	if !iso8583.Luhn(pan) {
		return RCInvalidCard, amount, nil
	}
	card, ok := is.cards[pan]
	if !ok {
		return RCInvalidCard, amount, nil
	}
	if card.Blocked {
		return RCDoNotHonour, amount, nil
	}
	if is.now().UTC().Format("0601") > card.Expiry {
		return RCExpiredCard, amount, nil
	}
	if exp, ok := req.Fields[14]; ok && exp != card.Expiry {
		return RCInvalidCard, amount, nil
	}
	if amount > card.TxnLimit {
		return RCExceedsLimit, amount, nil
	}
	if amount > card.available() {
		return RCInsufficientFunds, amount, nil
	}
	return RCApproved, amount, card
}

var reversalRequired = []int{2, 3, 4, 7, 11, 37, 41, 42, 49}

func (is *Issuer) reverse(req *iso8583.Message) *iso8583.Message {
	if missing(req, reversalRequired...) {
		return respond(req, RCFormatError, "")
	}
	is.mu.Lock()
	defer is.mu.Unlock()
	if is.chaosHit() {
		return respond(req, RCIssuerUnavailable, "")
	}
	rrn := req.Fields[37]
	rec, ok := is.auths[rrn]
	if !ok {
		is.tombstones[rrn] = true
		return respond(req, RCNoOriginal, "")
	}
	amount, err := strconv.ParseInt(req.Fields[4], 10, 64)
	if err != nil || rec.pan != req.Fields[2] || rec.amount != amount {
		return respond(req, RCNoOriginal, "")
	}
	if orig, ok := req.Fields[90]; ok {
		// Original data elements: MTI(4) STAN(6) date/time(10) acquirer(11) forwarder(11).
		if orig[:4] != "0100" || orig[4:10] != rec.stan {
			return respond(req, RCNoOriginal, "")
		}
	}
	if rec.approved && !rec.reversed {
		if card, ok := is.cards[rec.pan]; ok {
			card.held -= rec.amount
		}
		rec.reversed = true
	}
	// Already reversed, or the original was declined: nothing (more) to
	// release, acknowledge so the acquirer stops retrying.
	return respond(req, RCApproved, "")
}

func (is *Issuer) network(req *iso8583.Message) *iso8583.Message {
	if missing(req, 7, 11, 70) {
		return respond(req, RCFormatError, "")
	}
	return respond(req, RCApproved, "")
}
