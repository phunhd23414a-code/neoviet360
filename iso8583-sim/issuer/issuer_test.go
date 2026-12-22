package issuer

import (
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/phunhd23414a-code/neoviet360/iso8583-sim/iso8583"
)

var fixedNow = func() time.Time { return time.Date(2026, 12, 22, 9, 30, 0, 0, time.UTC) }

func newTestIssuer() *Issuer { return New(Config{Now: fixedNow}) }

func auth(pan, expiry string, amount int64, stan, rrn string) *iso8583.Message {
	m := iso8583.NewMessage("0100")
	m.Fields = map[int]string{
		2:  pan,
		3:  "000000",
		4:  fmt.Sprintf("%012d", amount),
		7:  "1222093000",
		11: stan,
		12: "163000",
		13: "1222",
		37: rrn,
		41: "TERM0001",
		42: "NEOVIET-MERCH01",
		49: "704",
	}
	if expiry != "" {
		m.Fields[14] = expiry
	}
	return m
}

func reversal(a *iso8583.Message) *iso8583.Message {
	r := a.Clone()
	r.MTI = "0400"
	delete(r.Fields, 14)
	return r
}

// roundTrip packs and unpacks to be sure every response is valid on the wire.
func roundTrip(t *testing.T, is *Issuer, req *iso8583.Message) *iso8583.Message {
	t.Helper()
	b, err := req.Pack()
	if err != nil {
		t.Fatalf("pack request: %v", err)
	}
	wire, err := iso8583.Unpack(b)
	if err != nil {
		t.Fatalf("unpack request: %v", err)
	}
	resp, err := is.Handle(wire)
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	rb, err := resp.Pack()
	if err != nil {
		t.Fatalf("pack response: %v", err)
	}
	out, err := iso8583.Unpack(rb)
	if err != nil {
		t.Fatalf("unpack response: %v", err)
	}
	return out
}

func TestResponseCodes(t *testing.T) {
	cases := []struct {
		name   string
		pan    string
		expiry string
		amount int64
		cur    string
		want   string
	}{
		{"approve", "4111111111111111", "2912", 150_000, "704", RCApproved},
		{"blocked", "4000000000000002", "2912", 150_000, "704", RCDoNotHonour},
		{"bad luhn", "4111111111111112", "2912", 150_000, "704", RCInvalidCard},
		{"unknown card", "4242424242424242", "2912", 150_000, "704", RCInvalidCard},
		{"expiry mismatch", "4111111111111111", "3001", 150_000, "704", RCInvalidCard},
		{"insufficient funds", "5555555555554444", "2812", 2_000_000, "704", RCInsufficientFunds},
		{"expired", "4012888888881881", "2401", 150_000, "704", RCExpiredCard},
		{"over limit", "4111111111111111", "2912", 25_000_000, "704", RCExceedsLimit},
		{"zero amount", "4111111111111111", "2912", 0, "704", RCInvalidAmount},
		{"non-VND currency", "4111111111111111", "2912", 150_000, "840", RCInvalidTxn},
	}
	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			is := newTestIssuer()
			req := auth(tc.pan, tc.expiry, tc.amount, fmt.Sprintf("%06d", i+1), fmt.Sprintf("RRN%09d", i+1))
			req.Fields[49] = tc.cur
			resp := roundTrip(t, is, req)
			if resp.MTI != "0110" {
				t.Fatalf("MTI %s", resp.MTI)
			}
			if got := resp.Fields[39]; got != tc.want {
				t.Fatalf("rc %s, want %s", got, tc.want)
			}
			_, hasAuth := resp.Fields[38]
			if hasAuth != (tc.want == RCApproved) {
				t.Fatalf("auth code presence %v for rc %s", hasAuth, tc.want)
			}
			if resp.Fields[11] != req.Fields[11] || resp.Fields[37] != req.Fields[37] {
				t.Fatal("STAN/RRN not echoed")
			}
		})
	}
}

func TestFormatErrorAndUnsupported(t *testing.T) {
	is := newTestIssuer()
	req := auth("4111111111111111", "2912", 1000, "000001", "RRN000000001")
	delete(req.Fields, 37)
	if rc := roundTrip(t, is, req).Fields[39]; rc != RCFormatError {
		t.Fatalf("rc %s", rc)
	}
	if _, err := is.Handle(iso8583.NewMessage("0200")); !errors.Is(err, ErrUnsupportedMTI) {
		t.Fatalf("err %v", err)
	}
	nm := iso8583.NewMessage("0800")
	nm.Fields = map[int]string{7: "1222093000", 11: "000009", 70: "301"}
	resp := roundTrip(t, is, nm)
	if resp.MTI != "0810" || resp.Fields[39] != RCApproved || resp.Fields[70] != "301" {
		t.Fatalf("echo test: %+v", resp)
	}
}

func TestChaosDeterministic(t *testing.T) {
	run := func() []string {
		is := New(Config{Now: fixedNow, ChaosRate: 0.5, Seed: 42})
		var rcs []string
		for i := 0; i < 20; i++ {
			resp := roundTrip(t, is, auth("4111111111111111", "2912", 1000, fmt.Sprintf("%06d", i), fmt.Sprintf("RRN%09d", i)))
			rcs = append(rcs, resp.Fields[39])
		}
		return rcs
	}
	a, b := run(), run()
	n91 := 0
	for i := range a {
		if a[i] != b[i] {
			t.Fatalf("not deterministic at %d: %s vs %s", i, a[i], b[i])
		}
		if a[i] == RCIssuerUnavailable {
			n91++
		} else if a[i] != RCApproved {
			t.Fatalf("unexpected rc %s", a[i])
		}
	}
	if n91 == 0 || n91 == len(a) {
		t.Fatalf("chaos 0.5 produced %d/20 91s", n91)
	}
	// Rate 1: always 91, and no hold is placed.
	is := New(Config{Now: fixedNow, ChaosRate: 1, Seed: 1})
	if rc := roundTrip(t, is, auth("4111111111111111", "2912", 1000, "000001", "RRN000000001")).Fields[39]; rc != RCIssuerUnavailable {
		t.Fatalf("rc %s", rc)
	}
	if _, held, _ := is.CardSnapshot("4111111111111111"); held != 0 {
		t.Fatalf("held %d after 91", held)
	}
}

func TestReversalReleasesHold(t *testing.T) {
	is := newTestIssuer()
	pan := "4111111111111111"
	a := auth(pan, "2912", 3_000_000, "000010", "RRN000000010")
	if rc := roundTrip(t, is, a).Fields[39]; rc != RCApproved {
		t.Fatalf("auth rc %s", rc)
	}
	if _, held, _ := is.CardSnapshot(pan); held != 3_000_000 {
		t.Fatalf("held %d", held)
	}
	r := reversal(a)
	r.Fields[90] = "0100" + "000010" + "1222093000" + "0000000000000000000000"
	for i := 0; i < 3; i++ { // idempotent: repeated reversals release once
		resp := roundTrip(t, is, r)
		if resp.MTI != "0410" || resp.Fields[39] != RCApproved {
			t.Fatalf("reversal %d: %s %s", i, resp.MTI, resp.Fields[39])
		}
		if _, held, _ := is.CardSnapshot(pan); held != 0 {
			t.Fatalf("held %d after reversal %d", held, i)
		}
	}
}

func TestReversalUnknownAndMismatch(t *testing.T) {
	is := newTestIssuer()
	pan := "4111111111111111"
	a := auth(pan, "2912", 1000, "000020", "RRN000000020")
	roundTrip(t, is, a)

	unknown := reversal(auth(pan, "2912", 1000, "000021", "RRN000000021"))
	if rc := roundTrip(t, is, unknown).Fields[39]; rc != RCNoOriginal {
		t.Fatalf("unknown: %s", rc)
	}
	wrongAmt := reversal(a)
	wrongAmt.Fields[4] = "000000000999"
	if rc := roundTrip(t, is, wrongAmt).Fields[39]; rc != RCInvalidTxn {
		t.Fatalf("amount mismatch: %s", rc)
	}
	wrongStan := reversal(a)
	wrongStan.Fields[90] = "0100" + "999999" + "1222093000" + "0000000000000000000000"
	if rc := roundTrip(t, is, wrongStan).Fields[39]; rc != RCInvalidTxn {
		t.Fatalf("orig STAN mismatch: %s", rc)
	}
	if _, held, _ := is.CardSnapshot(pan); held != 1000 {
		t.Fatalf("hold changed by rejected reversals: %d", held)
	}
	// Late authorization after a reversal already arrived for its RRN: no hold.
	late := auth(pan, "2912", 1000, "000021", "RRN000000021")
	if rc := roundTrip(t, is, late).Fields[39]; rc != RCDuplicate {
		t.Fatalf("late auth: %s", rc)
	}
	if _, held, _ := is.CardSnapshot(pan); held != 1000 {
		t.Fatalf("late auth placed hold: %d", held)
	}
}

func TestIdempotentResendAndDuplicate(t *testing.T) {
	is := newTestIssuer()
	pan := "4111111111111111"
	a := auth(pan, "2912", 500_000, "000030", "RRN000000030")
	first := roundTrip(t, is, a)
	for i := 0; i < 3; i++ {
		again := roundTrip(t, is, a)
		if again.Fields[39] != first.Fields[39] || again.Fields[38] != first.Fields[38] {
			t.Fatalf("resend differs: %v vs %v", again.Fields, first.Fields)
		}
	}
	if _, held, _ := is.CardSnapshot(pan); held != 500_000 {
		t.Fatalf("double hold: %d", held)
	}
	// Same RRN, different STAN or amount: duplicate transmission.
	dup := auth(pan, "2912", 500_000, "000031", "RRN000000030")
	if rc := roundTrip(t, is, dup).Fields[39]; rc != RCDuplicate {
		t.Fatalf("dup rc %s", rc)
	}
	dup2 := auth(pan, "2912", 600_000, "000030", "RRN000000030")
	if rc := roundTrip(t, is, dup2).Fields[39]; rc != RCDuplicate {
		t.Fatalf("dup2 rc %s", rc)
	}
	if _, held, _ := is.CardSnapshot(pan); held != 500_000 {
		t.Fatalf("hold after duplicates: %d", held)
	}
	// Declines are idempotent too.
	d := auth("5555555555554444", "2812", 2_000_000, "000040", "RRN000000040")
	if roundTrip(t, is, d).Fields[39] != RCInsufficientFunds || roundTrip(t, is, d).Fields[39] != RCInsufficientFunds {
		t.Fatal("decline resend changed")
	}
}

func TestHoldsReduceAvailable(t *testing.T) {
	is := newTestIssuer()
	pan := "5555555555554444" // balance 1,000,000
	if rc := roundTrip(t, is, auth(pan, "2812", 700_000, "000050", "RRN000000050")).Fields[39]; rc != RCApproved {
		t.Fatalf("first: %s", rc)
	}
	if rc := roundTrip(t, is, auth(pan, "2812", 400_000, "000051", "RRN000000051")).Fields[39]; rc != RCInsufficientFunds {
		t.Fatalf("second should be 51, got %s", rc)
	}
	roundTrip(t, is, reversal(auth(pan, "2812", 700_000, "000050", "RRN000000050")))
	if rc := roundTrip(t, is, auth(pan, "2812", 400_000, "000052", "RRN000000052")).Fields[39]; rc != RCApproved {
		t.Fatalf("after reversal: %s", rc)
	}
}

func TestConcurrentAuthorizations(t *testing.T) {
	is := newTestIssuer()
	pan := "4111111111111111" // balance 50,000,000
	const workers, per = 16, 50
	const amount = 100_000 // 800 approvals x 100,000 = 80,000,000 > balance
	var wg sync.WaitGroup
	var mu sync.Mutex
	approved := 0
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			for i := 0; i < per; i++ {
				rrn := fmt.Sprintf("C%02d%09d", w, i)
				req := auth(pan, "2912", amount, fmt.Sprintf("%06d", w*per+i), rrn)
				resp, err := is.Handle(req)
				if err != nil {
					t.Error(err)
					return
				}
				// Resend concurrently-ish: must not double hold.
				resp2, _ := is.Handle(req)
				if resp2.Fields[39] != resp.Fields[39] {
					t.Errorf("resend rc changed")
				}
				if resp.Fields[39] == RCApproved {
					mu.Lock()
					approved++
					mu.Unlock()
				}
			}
		}(w)
	}
	wg.Wait()
	_, held, _ := is.CardSnapshot(pan)
	if want := int64(approved) * amount; held != want {
		t.Fatalf("held %d, want %d", held, want)
	}
	if approved != 500 { // exactly balance / amount
		t.Fatalf("approved %d, want 500", approved)
	}
}

func TestResponseMTI(t *testing.T) {
	for in, want := range map[string]string{"0100": "0110", "0400": "0410", "0800": "0810", "0401": "0411"} {
		if got := ResponseMTI(in); got != want {
			t.Errorf("%s -> %s want %s", in, got, want)
		}
	}
}

// TestReversalMustMatchOriginal: a reversal whose RRN exists but whose
// identifying data differs from the authorization is answered 12 and leaves
// the hold untouched; the correct reversal still releases it exactly once.
func TestReversalMustMatchOriginal(t *testing.T) {
	is := newTestIssuer()
	pan := "4111111111111111"
	a := auth(pan, "2912", 2_500_000, "000060", "RRN000000060")
	if rc := roundTrip(t, is, a).Fields[39]; rc != RCApproved {
		t.Fatalf("auth rc %s", rc)
	}
	orig90 := "0100" + "000060" + "1222093000" + "0000000000000000000000"
	mutations := map[string]func(m *iso8583.Message){
		"currency USD":       func(m *iso8583.Message) { m.Fields[49] = "840" },
		"currency EUR":       func(m *iso8583.Message) { m.Fields[49] = "978" },
		"amount lower":       func(m *iso8583.Message) { m.Fields[4] = "000002400000" },
		"amount higher":      func(m *iso8583.Message) { m.Fields[4] = "000002500001" },
		"other test PAN":     func(m *iso8583.Message) { m.Fields[2] = "5555555555554444" },
		"unknown PAN":        func(m *iso8583.Message) { m.Fields[2] = "4242424242424242" },
		"processing code":    func(m *iso8583.Message) { m.Fields[3] = "200000" },
		"terminal":           func(m *iso8583.Message) { m.Fields[41] = "TERM0002" },
		"merchant":           func(m *iso8583.Message) { m.Fields[42] = "OTHER-MERCHANT1" },
		"original STAN":      func(m *iso8583.Message) { m.Fields[90] = "0100" + "000061" + orig90[10:] },
		"original MTI":       func(m *iso8583.Message) { m.Fields[90] = "0200" + orig90[4:] },
		"currency+amount ok": func(m *iso8583.Message) { m.Fields[49] = "840"; m.Fields[4] = "000000000100" },
	}
	for name, mutate := range mutations {
		r := reversal(a)
		r.Fields[90] = orig90
		mutate(r)
		for i := 0; i < 2; i++ { // retries of a bad reversal stay rejected
			resp := roundTrip(t, is, r)
			if resp.MTI != "0410" || resp.Fields[39] != RCInvalidTxn {
				t.Fatalf("%s: %s rc %s, want %s", name, resp.MTI, resp.Fields[39], RCInvalidTxn)
			}
		}
		if _, held, _ := is.CardSnapshot(pan); held != 2_500_000 {
			t.Fatalf("%s: hold changed to %d", name, held)
		}
		if _, held, _ := is.CardSnapshot("5555555555554444"); held != 0 {
			t.Fatalf("%s: other card hold changed to %d", name, held)
		}
	}
	// A mismatching reversal must not tombstone the RRN or poison the record:
	// the identical authorization resend still replays the original answer.
	if resp := roundTrip(t, is, a); resp.Fields[39] != RCApproved || resp.Fields[2] != pan {
		t.Fatalf("resend after bad reversals: %v", resp.Fields)
	}
	// The correct reversal (with and without field 90) releases exactly once.
	good := reversal(a)
	good.Fields[90] = orig90
	noOrig := reversal(a)
	for i, r := range []*iso8583.Message{good, good, noOrig} {
		if rc := roundTrip(t, is, r).Fields[39]; rc != RCApproved {
			t.Fatalf("good reversal %d: rc %s", i, rc)
		}
		if _, held, _ := is.CardSnapshot(pan); held != 0 {
			t.Fatalf("good reversal %d: held %d", i, held)
		}
	}
	// After release, a mismatching reversal is still rejected and nothing goes negative.
	bad := reversal(a)
	bad.Fields[49] = "840"
	if rc := roundTrip(t, is, bad).Fields[39]; rc != RCInvalidTxn {
		t.Fatalf("bad after release: %s", rc)
	}
	if _, held, _ := is.CardSnapshot(pan); held != 0 {
		t.Fatalf("held %d after release", held)
	}
}

// TestAuthRecordKeepsNoPAN: the stored authorization record carries a keyed
// hash of the PAN, never the PAN itself.
func TestAuthRecordKeepsNoPAN(t *testing.T) {
	is := newTestIssuer()
	pan := "4111111111111111"
	a := auth(pan, "2912", 1000, "000070", "RRN000000070")
	roundTrip(t, is, a)
	d := auth("4242424242424242", "2912", 1000, "000071", "RRN000000071") // declined, unknown card
	roundTrip(t, is, d)
	is.mu.Lock()
	defer is.mu.Unlock()
	for rrn, rec := range is.auths {
		dump := fmt.Sprintf("%+v %+v", *rec, rec.response.Fields)
		for _, p := range []string{pan, "4242424242424242"} {
			if strings.Contains(dump, p) {
				t.Fatalf("record %s stores PAN: %s", rrn, dump)
			}
		}
	}
}
