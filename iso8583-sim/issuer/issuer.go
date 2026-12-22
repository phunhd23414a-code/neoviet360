// Package issuer is an in-memory card issuer used to answer ISO 8583
// authorization (0100), reversal (0400) and network management (0800)
// requests. It only knows documented TEST card numbers; it is a simulator,
// not a payment system.
package issuer

import (
	"container/list"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"fmt"
	mrand "math/rand/v2"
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

	// RecordTTL is how long an authorization record or reversal tombstone is
	// kept. An approved, unreversed authorization expires RecordTTL after it
	// was approved and its hold is then released (like a real authorization
	// expiring); a declined or reversed record or a tombstone is forgotten
	// RecordTTL after it settled. Zero or negative means DefaultRecordTTL.
	RecordTTL time.Duration
	// MaxRecords caps authorization records + tombstones held in memory.
	// When full, the oldest settled entry (declined, reversed, tombstone) is
	// evicted; an active hold is never evicted before its TTL. If every entry
	// is an active hold, a new authorization or tombstone-creating reversal is
	// answered 91 and nothing is stored. Zero or negative means
	// DefaultMaxRecords.
	MaxRecords int
}

// Defaults for Config.RecordTTL and Config.MaxRecords.
const (
	DefaultRecordTTL  = 24 * time.Hour
	DefaultMaxRecords = 100_000
)

// entry is a node in one of the issuer's age-ordered lists. rec is nil for a
// tombstone. at is when the entry joined its current list.
type entry struct {
	rrn string
	rec *authRecord
	at  time.Time
}

type cardState struct {
	Card
	held int64
}

func (c *cardState) available() int64 { return c.Balance - c.held }

// authRecord is what the issuer remembers about an authorization, keyed by
// RRN. It deliberately does not keep the PAN: it keeps a keyed hash of it
// (HMAC-SHA256 with a per-process random key, so the stored value cannot be
// brute-forced back to a PAN without that key) plus the identifying fields a
// reversal must repeat, and a pointer to the card whose hold it placed.
type authRecord struct {
	fingerprint [32]byte // keyed hash of the idempotency-relevant fields
	panHash     [32]byte
	stan        string // DE11
	procCode    string // DE3
	amountField string // DE4 exactly as received (n12)
	currency    string // DE49
	terminal    string // DE41
	merchant    string // DE42
	amount      int64  // parsed DE4; held amount when approved
	card        *cardState
	approved    bool
	reversed    bool
	response    *iso8583.Message
	elem        *list.Element // node in Issuer.holds or Issuer.settled
}

// Issuer is safe for concurrent use.
type Issuer struct {
	mu         sync.Mutex
	cards      map[string]*cardState
	auths      map[string]*authRecord   // by RRN (field 37)
	tombstones map[string]*list.Element // RRNs reversed before the authorization arrived
	// holds lists approved, unreversed authorizations by approval time;
	// settled lists declined/reversed authorizations and tombstones by the
	// time they settled. Both are oldest first, so expiry and eviction only
	// ever look at the fronts.
	holds      *list.List
	settled    *list.List
	ttl        time.Duration
	maxRecords int
	rng        *mrand.Rand
	hashKey    []byte // per-process key for PAN / fingerprint hashing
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
	ttl := cfg.RecordTTL
	if ttl <= 0 {
		ttl = DefaultRecordTTL
	}
	maxRecords := cfg.MaxRecords
	if maxRecords <= 0 {
		maxRecords = DefaultMaxRecords
	}
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		panic("issuer: crypto/rand unavailable: " + err.Error())
	}
	is := &Issuer{
		cards:      make(map[string]*cardState, len(cards)),
		auths:      make(map[string]*authRecord),
		tombstones: make(map[string]*list.Element),
		holds:      list.New(),
		settled:    list.New(),
		ttl:        ttl,
		maxRecords: maxRecords,
		rng:        mrand.New(mrand.NewPCG(cfg.Seed, cfg.Seed^0x9E3779B97F4A7C15)),
		hashKey:    key,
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
	is.expire()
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

// keyedHash is HMAC-SHA256(hashKey, parts joined with 0x00 separators).
// ISO 8583 field values never contain 0x00, so the encoding is unambiguous.
func (is *Issuer) keyedHash(parts ...string) [32]byte {
	mac := hmac.New(sha256.New, is.hashKey)
	for i, p := range parts {
		if i > 0 {
			mac.Write([]byte{0})
		}
		mac.Write([]byte(p))
	}
	var out [32]byte
	copy(out[:], mac.Sum(nil))
	return out
}

func (is *Issuer) panHash(pan string) [32]byte { return is.keyedHash("pan", pan) }

// fingerprint identifies "the same authorization" for idempotent resends.
func (is *Issuer) fingerprint(req *iso8583.Message) [32]byte {
	f := req.Fields
	return is.keyedHash("auth", f[2], f[3], f[4], f[11], f[14], f[41], f[42], f[49])
}

func sameHash(a, b [32]byte) bool { return subtle.ConstantTimeCompare(a[:], b[:]) == 1 }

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
	is.expire()

	rrn := req.Fields[37]
	if rec, ok := is.auths[rrn]; ok {
		if sameHash(rec.fingerprint, is.fingerprint(req)) {
			return rec.replay(req) // idempotent resend: same answer, no new hold
		}
		return respond(req, RCDuplicate, "") // same RRN, different content
	}
	if _, ok := is.tombstones[rrn]; ok {
		// A reversal for this RRN already arrived (acquirer timed out); a late
		// authorization must not place a hold the acquirer will never release.
		return respond(req, RCDuplicate, "")
	}
	if is.chaosHit() {
		return respond(req, RCIssuerUnavailable, "") // not stored: a retry may succeed
	}
	if !is.makeRoom() {
		return respond(req, RCIssuerUnavailable, "") // memory full of active holds
	}

	rc, amount, card := is.decide(req)
	rec := &authRecord{
		fingerprint: is.fingerprint(req),
		panHash:     is.panHash(req.Fields[2]),
		stan:        req.Fields[11],
		procCode:    req.Fields[3],
		amountField: req.Fields[4],
		currency:    req.Fields[49],
		terminal:    req.Fields[41],
		merchant:    req.Fields[42],
		amount:      amount,
	}
	authCode := ""
	if rc == RCApproved {
		card.held += amount
		rec.card = card
		is.authSeq++
		authCode = fmt.Sprintf("A%05d", is.authSeq%100000)
		rec.approved = true
	}
	resp := respond(req, rc, authCode)
	rec.response = resp.Clone()
	delete(rec.response.Fields, 2) // keep no PAN at rest; replay re-adds it from the resend
	is.auths[rrn] = rec
	e := &entry{rrn: rrn, rec: rec, at: is.now()}
	if rec.approved {
		rec.elem = is.holds.PushBack(e)
	} else {
		rec.elem = is.settled.PushBack(e)
	}
	return resp
}

// replay returns the stored response for an identical resend. The stored copy
// has no field 2; the resend's fingerprint matched, so its PAN is the original.
func (rec *authRecord) replay(req *iso8583.Message) *iso8583.Message {
	resp := rec.response.Clone()
	if pan, ok := req.Fields[2]; ok {
		resp.Fields[2] = pan
	}
	return resp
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

// reversalRequired omits DE2: a PAN-less reversal (for acquirers that do not
// keep the PAN, e.g. a crash-recovery job) is identified by RRN + STAN.
var reversalRequired = []int{3, 4, 7, 11, 37, 41, 42, 49}

func (is *Issuer) reverse(req *iso8583.Message) *iso8583.Message {
	if missing(req, reversalRequired...) {
		return respond(req, RCFormatError, "")
	}
	is.mu.Lock()
	defer is.mu.Unlock()
	is.expire()
	if is.chaosHit() {
		return respond(req, RCIssuerUnavailable, "")
	}
	rrn := req.Fields[37]
	rec, ok := is.auths[rrn]
	if !ok {
		if _, seen := is.tombstones[rrn]; !seen {
			if !is.makeRoom() {
				// Cannot remember the RRN, so a late authorization could still
				// hold funds: ask the acquirer to retry rather than answer 25.
				return respond(req, RCIssuerUnavailable, "")
			}
			is.tombstones[rrn] = is.settled.PushBack(&entry{rrn: rrn, at: is.now()})
		}
		return respond(req, RCNoOriginal, "")
	}
	if !rec.matchesReversal(is, req) {
		// The RRN exists but the reversal does not describe that authorization
		// (different PAN, amount, currency, processing code, terminal, merchant,
		// original STAN, or - when PAN-less - STAN). Answer 12 and leave the hold untouched: releasing
		// it would let a reversal in another currency/amount free a VND hold,
		// and 25 would wrongly tell the acquirer the issuer never saw the RRN.
		return respond(req, RCInvalidTxn, "")
	}
	if rec.approved && !rec.reversed {
		if rec.card != nil {
			rec.card.held -= rec.amount
		}
		rec.reversed = true
		is.holds.Remove(rec.elem)
		rec.elem = is.settled.PushBack(&entry{rrn: rrn, rec: rec, at: is.now()})
	}
	// Already reversed, or the original was declined: nothing (more) to
	// release, acknowledge so the acquirer stops retrying.
	return respond(req, RCApproved, "")
}

// matchesReversal reports whether a reversal repeats the identifying data of
// the stored authorization. Field lengths are fixed by the codec (DE4 n12,
// DE49 n3, DE41 ans8, DE42 ans15, DE90 n42), so exact string comparison is
// the right test; DE4 is compared as received, not as a parsed integer.
//
// With DE2 present, the PAN must match (keyed-hash compare). Without DE2
// (PAN-less reversal for recovery), DE11 must equal the original STAN in
// addition to the RRN; every other check applies in both cases.
func (rec *authRecord) matchesReversal(is *Issuer, req *iso8583.Message) bool {
	f := req.Fields
	if pan, ok := f[2]; ok {
		if !sameHash(rec.panHash, is.panHash(pan)) {
			return false
		}
	} else if f[11] != rec.stan {
		return false
	}
	if f[4] != rec.amountField || f[49] != rec.currency || f[3] != rec.procCode ||
		f[41] != rec.terminal || f[42] != rec.merchant {
		return false
	}
	if orig, ok := f[90]; ok {
		// Original data elements: MTI(4) STAN(6) date/time(10) acquirer(11) forwarder(11).
		if len(orig) < 10 || orig[:4] != "0100" || orig[4:10] != rec.stan {
			return false
		}
	}
	return true
}

// Authorization states reported by Status.
const (
	StateUnknown    = "unknown"    // no authorization with that RRN
	StateTombstoned = "tombstoned" // a reversal arrived first; a late authorization will get 94
	StateMismatch   = "mismatch"   // the RRN exists but with a different STAN
	StateHeld       = "held"       // approved and the hold is in place
	StateReversed   = "reversed"   // approved, then reversed (hold released)
	StateDeclined   = "declined"   // answered with a non-00 code, nothing held
)

// AuthStatus is a PAN-free view of an authorization, for reconciliation.
type AuthStatus struct {
	State        string
	ResponseCode string // field 39 of the original answer; "" unless found
	AuthCode     string // field 38 when approved
	AmountField  string // DE4 as received (n12); "" unless found
	Currency     string // DE49; "" unless found
}

// Status reports, without changing anything, what the issuer knows about the
// authorization with this RRN and STAN. It never returns the PAN, and it is
// not subject to chaos (91): reconciliation must be able to rely on it. The
// only state it can change is TTL expiry, which is due regardless.
func (is *Issuer) Status(rrn, stan string) AuthStatus {
	is.mu.Lock()
	defer is.mu.Unlock()
	is.expire()
	rec, ok := is.auths[rrn]
	if !ok {
		if _, ok := is.tombstones[rrn]; ok {
			return AuthStatus{State: StateTombstoned}
		}
		return AuthStatus{State: StateUnknown}
	}
	if rec.stan != stan {
		return AuthStatus{State: StateMismatch}
	}
	st := AuthStatus{
		ResponseCode: rec.response.Fields[39],
		AuthCode:     rec.response.Fields[38],
		AmountField:  rec.amountField,
		Currency:     rec.currency,
	}
	switch {
	case !rec.approved:
		st.State = StateDeclined
	case rec.reversed:
		st.State = StateReversed
	default:
		st.State = StateHeld
	}
	return st
}

func (is *Issuer) network(req *iso8583.Message) *iso8583.Message {
	if missing(req, 7, 11, 70) {
		return respond(req, RCFormatError, "")
	}
	return respond(req, RCApproved, "")
}

// Records reports how many authorization records and tombstones are held
// (for tests/ops).
func (is *Issuer) Records() (auths, tombstones int) {
	is.mu.Lock()
	defer is.mu.Unlock()
	is.expire()
	return len(is.auths), len(is.tombstones)
}

// expire drops entries older than the TTL from the front of both lists. An
// expiring active hold releases its funds. Caller holds is.mu.
func (is *Issuer) expire() {
	now := is.now()
	for el := is.holds.Front(); el != nil; el = is.holds.Front() {
		e := el.Value.(*entry)
		if now.Sub(e.at) < is.ttl {
			break
		}
		is.holds.Remove(el)
		if e.rec.card != nil {
			e.rec.card.held -= e.rec.amount
		}
		delete(is.auths, e.rrn)
	}
	for el := is.settled.Front(); el != nil; el = is.settled.Front() {
		if now.Sub(el.Value.(*entry).at) < is.ttl {
			break
		}
		is.dropSettled(el)
	}
}

// dropSettled forgets a settled entry. Caller holds is.mu.
func (is *Issuer) dropSettled(el *list.Element) {
	e := is.settled.Remove(el).(*entry)
	if e.rec != nil {
		delete(is.auths, e.rrn)
	} else {
		delete(is.tombstones, e.rrn)
	}
}

// makeRoom evicts the oldest settled entries until one more entry fits under
// MaxRecords. Active holds are never evicted here; it reports false when the
// store is full of them. Caller holds is.mu and has already called expire.
func (is *Issuer) makeRoom() bool {
	for is.holds.Len()+is.settled.Len() >= is.maxRecords {
		el := is.settled.Front()
		if el == nil {
			return false
		}
		is.dropSettled(el)
	}
	return true
}
