package issuer

import (
	"fmt"
	"sync"
	"testing"
	"time"
)

// clock is a settable test clock.
type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t = c.t.Add(d)
}

func newClock() *clock { return &clock{t: fixedNow()} }

const healthyPAN = "4111111111111111"

func TestResendWithDifferentExpiryIsDuplicate(t *testing.T) {
	is := newTestIssuer()
	a := auth(healthyPAN, "2912", 1000, "000001", "EXP000000001")
	if rc := roundTrip(t, is, a).Fields[39]; rc != RCApproved {
		t.Fatalf("first auth rc %s", rc)
	}
	other := a.Clone()
	other.Fields[14] = "2812"
	if rc := roundTrip(t, is, other).Fields[39]; rc != RCDuplicate {
		t.Fatalf("resend with other DE14: rc %s, want 94", rc)
	}
	noExp := a.Clone()
	delete(noExp.Fields, 14)
	if rc := roundTrip(t, is, noExp).Fields[39]; rc != RCDuplicate {
		t.Fatalf("resend without DE14: rc %s, want 94", rc)
	}
	if _, held, _ := is.CardSnapshot(healthyPAN); held != 1000 {
		t.Fatalf("held %d, want 1000 (no second hold)", held)
	}
	if rc := roundTrip(t, is, a).Fields[39]; rc != RCApproved {
		t.Fatalf("identical resend rc %s, want replayed 00", rc)
	}
}

func TestHoldExpiresAfterTTLAndIsReleased(t *testing.T) {
	clk := newClock()
	is := New(Config{Now: clk.now, RecordTTL: time.Hour})
	a := auth(healthyPAN, "2912", 5000, "000001", "TTL000000001")
	if rc := roundTrip(t, is, a).Fields[39]; rc != RCApproved {
		t.Fatalf("rc %s", rc)
	}
	clk.advance(time.Hour - time.Second)
	if st := is.Status("TTL000000001", "000001"); st.State != StateHeld {
		t.Fatalf("before TTL: state %s", st.State)
	}
	if _, held, _ := is.CardSnapshot(healthyPAN); held != 5000 {
		t.Fatalf("before TTL held %d", held)
	}
	clk.advance(time.Second)
	if _, held, _ := is.CardSnapshot(healthyPAN); held != 0 {
		t.Fatalf("after TTL held %d, want 0", held)
	}
	if st := is.Status("TTL000000001", "000001"); st.State != StateUnknown {
		t.Fatalf("after TTL: state %s", st.State)
	}
	if n, _ := is.Records(); n != 0 {
		t.Fatalf("records %d", n)
	}
	// A reversal after expiry finds nothing and must not release twice.
	if rc := roundTrip(t, is, reversal(a)).Fields[39]; rc != RCNoOriginal {
		t.Fatalf("late reversal rc %s", rc)
	}
	if _, held, _ := is.CardSnapshot(healthyPAN); held != 0 {
		t.Fatalf("held %d after late reversal", held)
	}
}

func TestReversedRecordAndTombstoneExpire(t *testing.T) {
	clk := newClock()
	is := New(Config{Now: clk.now, RecordTTL: time.Hour})
	a := auth(healthyPAN, "2912", 700, "000001", "TTL000000002")
	roundTrip(t, is, a)
	clk.advance(50 * time.Minute)
	if rc := roundTrip(t, is, reversal(a)).Fields[39]; rc != RCApproved {
		t.Fatalf("reversal rc %s", rc)
	}
	tomb := auth(healthyPAN, "2912", 700, "000002", "TTL000000003")
	roundTrip(t, is, reversal(tomb)) // 25, tombstoned
	// The reversed record is kept for a full TTL after it settled.
	clk.advance(59 * time.Minute)
	if st := is.Status("TTL000000002", "000001"); st.State != StateReversed {
		t.Fatalf("reversed record state %s", st.State)
	}
	if rc := roundTrip(t, is, tomb).Fields[39]; rc != RCDuplicate {
		t.Fatalf("late auth on tombstone rc %s", rc)
	}
	clk.advance(time.Minute)
	if a, tb := is.Records(); a != 0 || tb != 0 {
		t.Fatalf("records %d/%d after TTL", a, tb)
	}
	if _, held, _ := is.CardSnapshot(healthyPAN); held != 0 {
		t.Fatalf("held %d", held)
	}
}

func TestEvictionNeverDropsActiveHold(t *testing.T) {
	clk := newClock()
	is := New(Config{Now: clk.now, RecordTTL: time.Hour, MaxRecords: 3})
	held := auth(healthyPAN, "2912", 1000, "000001", "CAP000000001")
	if rc := roundTrip(t, is, held).Fields[39]; rc != RCApproved {
		t.Fatalf("rc %s", rc)
	}
	// Flood with settled entries: declines and tombstones.
	for i := 0; i < 20; i++ {
		clk.advance(time.Second)
		if i%2 == 0 {
			roundTrip(t, is, auth(healthyPAN, "2912", 0, "000002", fmt.Sprintf("DEC%09d", i))) // 13
		} else {
			roundTrip(t, is, reversal(auth(healthyPAN, "2912", 1, "000003", fmt.Sprintf("TMB%09d", i)))) // 25
		}
		a, tb := is.Records()
		if a+tb > 3 {
			t.Fatalf("records %d+%d exceed cap", a, tb)
		}
		if st := is.Status("CAP000000001", "000001"); st.State != StateHeld {
			t.Fatalf("iteration %d: active hold evicted (state %s)", i, st.State)
		}
	}
	// Oldest-first: the newest settled entries survive.
	if _, ok := is.auths["DEC000000018"]; !ok {
		t.Fatal("newest decline was evicted")
	}
	if _, ok := is.tombstones["TMB000000019"]; !ok {
		t.Fatal("newest tombstone was evicted")
	}
	if _, ok := is.auths["DEC000000000"]; ok {
		t.Fatal("oldest decline survived")
	}

	// Fill the store with active holds: new work is refused with 91, nothing stored.
	for i := 2; i <= 3; i++ {
		if rc := roundTrip(t, is, auth(healthyPAN, "2912", 1000, fmt.Sprintf("%06d", i), fmt.Sprintf("CAP%09d", i))).Fields[39]; rc != RCApproved {
			t.Fatalf("hold %d rc %s", i, rc)
		}
	}
	if rc := roundTrip(t, is, auth(healthyPAN, "2912", 1000, "000009", "CAP000000009")).Fields[39]; rc != RCIssuerUnavailable {
		t.Fatalf("auth with store full of holds: rc %s, want 91", rc)
	}
	if rc := roundTrip(t, is, reversal(auth(healthyPAN, "2912", 1, "000010", "CAP000000010"))).Fields[39]; rc != RCIssuerUnavailable {
		t.Fatalf("tombstoning reversal with store full of holds: rc %s, want 91", rc)
	}
	if _, h, _ := is.CardSnapshot(healthyPAN); h != 3000 {
		t.Fatalf("held %d, want 3000", h)
	}
	// Reversing a held auth still works at capacity and frees room.
	if rc := roundTrip(t, is, reversal(held)).Fields[39]; rc != RCApproved {
		t.Fatalf("reversal at capacity rc %s", rc)
	}
	if _, h, _ := is.CardSnapshot(healthyPAN); h != 2000 {
		t.Fatalf("held %d after reversal, want 2000", h)
	}
	if rc := roundTrip(t, is, auth(healthyPAN, "2912", 1000, "000009", "CAP000000009")).Fields[39]; rc != RCApproved {
		t.Fatalf("auth after room freed: rc %s", rc)
	}
	// Holds expire at their TTL and release funds.
	clk.advance(time.Hour)
	if _, h, _ := is.CardSnapshot(healthyPAN); h != 0 {
		t.Fatalf("held %d after TTL, want 0", h)
	}
	if a, tb := is.Records(); a+tb != 0 {
		t.Fatalf("records %d+%d after TTL", a, tb)
	}
}

func TestDefaultsApplied(t *testing.T) {
	is := New(Config{Now: fixedNow, RecordTTL: -1, MaxRecords: -5})
	if is.ttl != DefaultRecordTTL || is.maxRecords != DefaultMaxRecords {
		t.Fatalf("ttl %v max %d", is.ttl, is.maxRecords)
	}
}
