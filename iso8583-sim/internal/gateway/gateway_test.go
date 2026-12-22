package gateway

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/phunhd23414a-code/neoviet360/iso8583-sim/iso8583"
	"github.com/phunhd23414a-code/neoviet360/iso8583-sim/issuer"
)

const testPAN = "4111111111111111"

var fixedNow = func() time.Time { return time.Date(2026, 12, 22, 2, 30, 15, 0, time.UTC) }

func newServer(t *testing.T) (*httptest.Server, *bytes.Buffer, *issuer.Issuer) {
	t.Helper()
	var logs bytes.Buffer
	iss := issuer.New(issuer.Config{Now: fixedNow})
	gw := &Gateway{Issuer: iss, Logger: slog.New(slog.NewJSONHandler(&logs, nil)), Now: fixedNow}
	srv := httptest.NewServer(gw.Handler())
	t.Cleanup(srv.Close)
	return srv, &logs, iss
}

func post(t *testing.T, srv *httptest.Server, path, body string) (int, []byte) {
	t.Helper()
	resp, err := http.Post(srv.URL+path, "application/json", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}

func body(pan string, amount int64, stan, rrn string) string {
	b, _ := json.Marshal(TxnRequest{
		PAN: pan, AmountMinor: amount, Currency: "704", STAN: stan, RRN: rrn,
		TerminalID: "NV000001", MerchantID: "NEOVIET360", Expiry: "2912",
	})
	return string(b)
}

func TestAuthorizeApproveAndMasking(t *testing.T) {
	srv, logs, _ := newServer(t)
	code, raw := post(t, srv, "/authorize", body(testPAN, 150_000, "123", "777"))
	if code != http.StatusOK {
		t.Fatalf("status %d: %s", code, raw)
	}
	var out TxnResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	if out.MTI != "0110" || out.ResponseCode != "00" || !out.Approved || len(out.AuthCode) != 6 {
		t.Fatalf("unexpected: %+v", out)
	}
	if out.Fields["2"] != "411111******1111" {
		t.Fatalf("field 2 = %q", out.Fields["2"])
	}
	if out.Fields["11"] != "000123" || out.Fields["37"] != "000000000777" || out.Fields["42"] != "NEOVIET360     " {
		t.Fatalf("padding: %v", out.Fields)
	}
	// Field 7 is UTC; 12/13 are Vietnam time (UTC+7).
	if out.Fields["7"] != "1222023015" {
		t.Fatalf("field 7 %q", out.Fields["7"])
	}
	// request_hex is the real wire message with only the PAN middle digits masked.
	reqBytes, err := iso8583.FromHex(out.RequestHex)
	if err != nil {
		t.Fatal(err)
	}
	if string(reqBytes[:4]) != "0100" || !bytes.Contains(reqBytes, []byte("16411111******1111")) {
		t.Fatalf("request bytes %q", reqBytes)
	}
	if _, err := iso8583.FromHex(out.ResponseHex); err != nil {
		t.Fatal(err)
	}
	for name, s := range map[string]string{"response body": string(raw), "logs": logs.String()} {
		if strings.Contains(s, testPAN) || strings.Contains(s, iso8583.Hex([]byte(testPAN))) {
			t.Fatalf("unmasked PAN in %s", name)
		}
	}
	if !strings.Contains(logs.String(), "411111******1111") {
		t.Fatalf("masked PAN not logged: %s", logs.String())
	}
}

func TestDeclineAndReverse(t *testing.T) {
	srv, _, iss := newServer(t)
	lowBal := strings.Replace(body("5555555555554444", 2_000_000, "1", "R1"), `"expiry":"2912"`, `"expiry":"2812"`, 1)
	_, raw := post(t, srv, "/authorize", lowBal)
	var out TxnResponse
	_ = json.Unmarshal(raw, &out)
	if out.ResponseCode != "51" || out.Approved || out.AuthCode != "" {
		t.Fatalf("expected 51: %+v", out)
	}

	_, raw = post(t, srv, "/authorize", body(testPAN, 2_000_000, "2", "R2"))
	_ = json.Unmarshal(raw, &out)
	if out.ResponseCode != "00" {
		t.Fatalf("auth: %+v", out)
	}
	if _, held, _ := iss.CardSnapshot(testPAN); held != 2_000_000 {
		t.Fatalf("held %d", held)
	}
	code, raw := post(t, srv, "/reverse", body(testPAN, 2_000_000, "2", "R2"))
	_ = json.Unmarshal(raw, &out)
	if code != 200 || out.MTI != "0410" || out.ResponseCode != "00" {
		t.Fatalf("reverse: %d %s", code, raw)
	}
	if !strings.HasPrefix(out.Fields["2"], "411111") || strings.Contains(string(raw), testPAN) {
		t.Fatal("reverse leaked PAN")
	}
	if _, held, _ := iss.CardSnapshot(testPAN); held != 0 {
		t.Fatalf("held after reverse %d", held)
	}
	_, raw = post(t, srv, "/reverse", body(testPAN, 1000, "3", "UNKNOWN"))
	_ = json.Unmarshal(raw, &out)
	if out.ResponseCode != "25" {
		t.Fatalf("unknown reversal: %+v", out)
	}
}

func TestValidationErrors(t *testing.T) {
	srv, logs, _ := newServer(t)
	cases := map[string]string{
		"not json":       "{",
		"unknown field":  `{"pan":"4111111111111111","bogus":1}`,
		"zero amount":    body(testPAN, 0, "1", "1"),
		"short pan":      body("41111", 100, "1", "1"),
		"letter in pan":  body("41111111111111x1", 100, "1", "1"),
		"long stan":      body(testPAN, 100, "1234567", "1"),
		"alpha stan":     body(testPAN, 100, "12a", "1"),
		"long rrn":       body(testPAN, 100, "1", "1234567890123"),
		"bad rrn chars":  body(testPAN, 100, "1", "AB-1"),
		"missing expiry": `{"pan":"4111111111111111","amount_minor":100,"stan":"1","rrn":"1","terminal_id":"T","merchant_id":"M"}`,
		"trailing json":  body(testPAN, 100, "1", "1") + "{}",
	}
	for name, b := range cases {
		code, raw := post(t, srv, "/authorize", b)
		if code != http.StatusBadRequest {
			t.Errorf("%s: status %d %s", name, code, raw)
		}
		if strings.Contains(string(raw), testPAN) {
			t.Errorf("%s: PAN echoed in error", name)
		}
	}
	if strings.Contains(logs.String(), testPAN) {
		t.Fatal("PAN in logs")
	}
	big := `{"pan":"` + strings.Repeat("1", MaxBodyBytes+10) + `"}`
	if code, _ := post(t, srv, "/authorize", big); code != http.StatusRequestEntityTooLarge {
		t.Fatalf("big body: %d", code)
	}
}

func TestHealthAndMethods(t *testing.T) {
	srv, _, _ := newServer(t)
	resp, err := http.Get(srv.URL + "/health")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(string(b), `"ok"`) {
		t.Fatalf("health %d %s", resp.StatusCode, b)
	}
	resp, err = http.Get(srv.URL + "/authorize")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("GET /authorize: %d", resp.StatusCode)
	}
}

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

// TestInvalidInputNeverEchoesPAN: rejected requests that carry a PAN (in the
// pan field or smuggled into other fields) must not return or log any run of
// >= 12 consecutive PAN digits, in clear or hex.
func TestInvalidInputNeverEchoesPAN(t *testing.T) {
	srv, logs, _ := newServer(t)
	const pan12 = "123456789012"
	withField := func(mut func(*TxnRequest)) string {
		r := TxnRequest{PAN: testPAN, AmountMinor: 100, Currency: "704", STAN: "1", RRN: "1",
			TerminalID: "NV000001", MerchantID: "NEOVIET360", Expiry: "2912"}
		mut(&r)
		b, _ := json.Marshal(r)
		return string(b)
	}
	cases := map[string]string{
		"pan too long":        withField(func(r *TxnRequest) { r.PAN = testPAN + "0000" }),
		"pan with letter":     withField(func(r *TxnRequest) { r.PAN = testPAN[:15] + "x" + pan12 }),
		"pan in currency":     withField(func(r *TxnRequest) { r.Currency = testPAN }),
		"pan in terminal":     withField(func(r *TxnRequest) { r.TerminalID = testPAN }),
		"pan in merchant":     withField(func(r *TxnRequest) { r.MerchantID = testPAN }),
		"pan in stan":         withField(func(r *TxnRequest) { r.STAN = testPAN }),
		"pan in rrn":          withField(func(r *TxnRequest) { r.RRN = testPAN }),
		"pan in expiry":       withField(func(r *TxnRequest) { r.Expiry = testPAN }),
		"pan in orig stan":    withField(func(r *TxnRequest) { r.OriginalSTAN = testPAN }),
		"12-digit pan, alpha": withField(func(r *TxnRequest) { r.PAN = pan12 + "A" }),
		"unknown key":         `{"pan":"` + testPAN + `","x":"` + pan12 + `"}`,
		"bad json":            `{"pan":"` + testPAN + `"`,
	}
	for name, b := range cases {
		for _, path := range []string{"/authorize", "/reverse"} {
			if name == "pan in orig stan" && path == "/authorize" {
				continue // original_stan is only read by /reverse
			}
			code, raw := post(t, srv, path, b)
			if code != http.StatusBadRequest {
				t.Fatalf("%s %s: status %d %s", name, path, code, raw)
			}
			for _, p := range []string{testPAN, pan12} {
				for _, r := range panRuns(p) {
					if strings.Contains(string(raw), r) {
						t.Fatalf("%s %s: response leaks %q: %s", name, path, r, raw)
					}
				}
			}
		}
	}
	for _, p := range []string{testPAN, pan12} {
		for _, r := range panRuns(p) {
			if strings.Contains(logs.String(), r) {
				t.Fatalf("logs leak %q: %s", r, logs.String())
			}
		}
	}
}

// TestReverseCurrencyMismatchKeepsHold: over HTTP, a reversal in another
// currency is answered 12 and does not release the VND hold.
func TestReverseCurrencyMismatchKeepsHold(t *testing.T) {
	srv, _, iss := newServer(t)
	_, raw := post(t, srv, "/authorize", body(testPAN, 1_000_000, "5", "R5"))
	var out TxnResponse
	_ = json.Unmarshal(raw, &out)
	if out.ResponseCode != "00" {
		t.Fatalf("auth %+v", out)
	}
	usd := strings.Replace(body(testPAN, 1_000_000, "5", "R5"), `"currency":"704"`, `"currency":"840"`, 1)
	_, raw = post(t, srv, "/reverse", usd)
	_ = json.Unmarshal(raw, &out)
	if out.ResponseCode != "12" || out.Approved {
		t.Fatalf("USD reversal: %+v", out)
	}
	if _, held, _ := iss.CardSnapshot(testPAN); held != 1_000_000 {
		t.Fatalf("held %d after mismatching reversal", held)
	}
	_, raw = post(t, srv, "/reverse", body(testPAN, 1_000_000, "5", "R5"))
	_ = json.Unmarshal(raw, &out)
	if out.ResponseCode != "00" {
		t.Fatalf("VND reversal: %+v", out)
	}
	if _, held, _ := iss.CardSnapshot(testPAN); held != 0 {
		t.Fatalf("held %d after reversal", held)
	}
}

func panless(amount int64, stan, rrn string, mut func(*TxnRequest)) string {
	r := TxnRequest{AmountMinor: amount, Currency: "704", STAN: stan, RRN: rrn,
		TerminalID: "NV000001", MerchantID: "NEOVIET360"}
	if mut != nil {
		mut(&r)
	}
	b, _ := json.Marshal(r)
	return string(b)
}

func status(t *testing.T, srv *httptest.Server, rrn, stan string) (StatusResponse, string) {
	t.Helper()
	b, _ := json.Marshal(StatusRequest{RRN: rrn, STAN: stan})
	code, raw := post(t, srv, "/status", string(b))
	if code != http.StatusOK {
		t.Fatalf("status %d: %s", code, raw)
	}
	var out StatusResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out, string(raw)
}

func assertNoPAN(t *testing.T, what, s string, pans ...string) {
	t.Helper()
	for _, p := range pans {
		for _, r := range panRuns(p) {
			if strings.Contains(s, r) {
				t.Fatalf("%s leaks %q: %s", what, r, s)
			}
		}
		if strings.Contains(s, iso8583.MaskPAN(p)) {
			t.Fatalf("%s carries masked PAN: %s", what, s)
		}
	}
}

// TestRecoveryWithoutPAN: the crash-recovery flow. Status finds the stuck
// authorization, a PAN-less reversal releases it once, bad PAN-less
// reversals are refused with the hold unchanged, and nothing returns or logs
// PAN data.
func TestRecoveryWithoutPAN(t *testing.T) {
	srv, logs, iss := newServer(t)
	const lowPAN = "5555555555554444"
	_, raw := post(t, srv, "/authorize", body(testPAN, 700_000, "41", "REC1"))
	var out TxnResponse
	_ = json.Unmarshal(raw, &out)
	if out.ResponseCode != "00" {
		t.Fatalf("auth %+v", out)
	}
	decl := strings.Replace(body(lowPAN, 2_000_000, "42", "REC2"), `"expiry":"2912"`, `"expiry":"2812"`, 1)
	_, raw = post(t, srv, "/authorize", decl)
	_ = json.Unmarshal(raw, &out)
	if out.ResponseCode != "51" {
		t.Fatalf("decline %+v", out)
	}
	logs.Reset() // only the recovery traffic below is checked for PAN data

	var bodies []string
	st, sraw := status(t, srv, "REC1", "41")
	bodies = append(bodies, sraw)
	if st.State != "held" || st.ResponseCode != "00" || st.AmountMinor != 700_000 || st.Currency != "704" ||
		st.RRN != "00000000REC1" || st.STAN != "000041" {
		t.Fatalf("held status %+v", st)
	}
	st, sraw = status(t, srv, "REC2", "42")
	bodies = append(bodies, sraw)
	if st.State != "declined" || st.ResponseCode != "51" || st.AmountMinor != 2_000_000 {
		t.Fatalf("declined status %+v", st)
	}
	st, sraw = status(t, srv, "NOPE", "43")
	bodies = append(bodies, sraw)
	if st.State != "unknown" || st.ResponseCode != "" || st.AmountMinor != 0 || st.Detail != "" {
		t.Fatalf("unknown status %+v", st)
	}
	st, _ = status(t, srv, "REC1", "49")
	if st.State != "unknown" || st.Detail != "stan_mismatch" || st.AmountMinor != 0 {
		t.Fatalf("stan mismatch status %+v", st)
	}

	bad := map[string]string{
		"amount":   panless(700_001, "41", "REC1", nil),
		"currency": panless(700_000, "41", "REC1", func(r *TxnRequest) { r.Currency = "840" }),
		"stan":     panless(700_000, "40", "REC1", nil),
		"terminal": panless(700_000, "41", "REC1", func(r *TxnRequest) { r.TerminalID = "NV000002" }),
		"merchant": panless(700_000, "41", "REC1", func(r *TxnRequest) { r.MerchantID = "OTHER" }),
	}
	for name, b := range bad {
		code, raw := post(t, srv, "/reverse", b)
		var out TxnResponse
		_ = json.Unmarshal(raw, &out)
		if code != 200 || out.ResponseCode != "12" || out.Approved {
			t.Fatalf("%s: %d %s", name, code, raw)
		}
		if _, ok := out.Fields["2"]; ok {
			t.Fatalf("%s: field 2 in response", name)
		}
		bodies = append(bodies, string(raw))
		if _, held, _ := iss.CardSnapshot(testPAN); held != 700_000 {
			t.Fatalf("%s: held %d", name, held)
		}
	}
	for i := 0; i < 3; i++ {
		code, raw := post(t, srv, "/reverse", panless(700_000, "41", "REC1", nil))
		var out TxnResponse
		_ = json.Unmarshal(raw, &out)
		if _, ok := out.Fields["2"]; ok {
			t.Fatalf("reversal %d: field 2 in response", i)
		}
		if code != 200 || out.MTI != "0410" || out.ResponseCode != "00" {
			t.Fatalf("reversal %d: %d %s", i, code, raw)
		}
		bodies = append(bodies, string(raw))
		if _, held, _ := iss.CardSnapshot(testPAN); held != 0 {
			t.Fatalf("reversal %d: held %d", i, held)
		}
	}
	st, sraw = status(t, srv, "REC1", "41")
	bodies = append(bodies, sraw)
	if st.State != "reversed" || st.AmountMinor != 700_000 {
		t.Fatalf("reversed status %+v", st)
	}
	for i, b := range bodies {
		assertNoPAN(t, fmt.Sprintf("body %d", i), b, testPAN, lowPAN)
	}
	assertNoPAN(t, "logs", logs.String(), testPAN, lowPAN)
}

func TestPANlessOnlyForReverse(t *testing.T) {
	srv, _, _ := newServer(t)
	noPAN := panless(1000, "1", "1", func(r *TxnRequest) { r.Expiry = "2912" })
	if code, raw := post(t, srv, "/authorize", noPAN); code != http.StatusBadRequest {
		t.Fatalf("authorize without pan: %d %s", code, raw)
	}
	for _, p := range []string{"41111", "41111111111111x1", testPAN + "0000"} {
		b := panless(1000, "1", "1", func(r *TxnRequest) { r.PAN = p })
		if code, raw := post(t, srv, "/reverse", b); code != http.StatusBadRequest {
			t.Fatalf("reverse with malformed pan %q: %d %s", p, code, raw)
		}
	}
	for name, b := range map[string]string{
		"bad stan":    `{"rrn":"1","stan":"12a"}`,
		"no stan":     `{"rrn":"1"}`,
		"bad rrn":     `{"rrn":"AB-1","stan":"1"}`,
		"long rrn":    `{"rrn":"1234567890123","stan":"1"}`,
		"pan in body": `{"rrn":"1","stan":"1","pan":"` + testPAN + `"}`,
	} {
		code, raw := post(t, srv, "/status", b)
		if code != http.StatusBadRequest {
			t.Fatalf("status %s: %d %s", name, code, raw)
		}
		assertNoPAN(t, name, string(raw), testPAN)
	}
}

// TestStrictBodyTrailingData: a body is exactly one JSON object followed by
// at most a little whitespace. Anything else after it (garbage, a second
// object, whitespace that runs past MaxBodyBytes) and oversize bodies are
// refused before the issuer is called, so no hold is placed or released.
func TestStrictBodyTrailingData(t *testing.T) {
	srv, _, iss := newServer(t)
	_, raw := post(t, srv, "/authorize", body(testPAN, 400_000, "61", "TRL1"))
	var out TxnResponse
	_ = json.Unmarshal(raw, &out)
	if out.ResponseCode != "00" {
		t.Fatalf("auth %+v", out)
	}
	_, heldBefore, _ := iss.CardSnapshot(testPAN)
	if heldBefore != 400_000 {
		t.Fatalf("held %d after auth", heldBefore)
	}

	bigWS := strings.Repeat(" ", MaxBodyBytes+1024)
	auth := body(testPAN, 250_000, "62", "TRL2")
	rev := body(testPAN, 400_000, "61", "TRL1")
	cases := []struct {
		name, suffix string
		want         int
	}{
		{"garbage", "garbage", http.StatusBadRequest},
		{"garbage after newline", "\n}", http.StatusBadRequest},
		{"second object", `{"pan":"` + testPAN + `"}`, http.StatusBadRequest},
		{"second object after ws", "\n\t {}", http.StatusBadRequest},
		{"array", "[]", http.StatusBadRequest},
		{"huge whitespace then garbage", bigWS + "x", http.StatusRequestEntityTooLarge},
		{"huge whitespace then object", bigWS + "{}", http.StatusRequestEntityTooLarge},
		{"huge whitespace only", bigWS, http.StatusRequestEntityTooLarge},
	}
	for _, path := range []string{"/authorize", "/reverse", "/status"} {
		base := auth
		switch path {
		case "/reverse":
			base = rev
		case "/status":
			base = `{"rrn":"TRL1","stan":"61"}`
		}
		for _, c := range cases {
			code, raw := post(t, srv, path, base+c.suffix)
			if code != c.want {
				t.Fatalf("%s %s: status %d want %d: %s", path, c.name, code, c.want, raw)
			}
			if _, held, _ := iss.CardSnapshot(testPAN); held != heldBefore {
				t.Fatalf("%s %s: held %d, want %d unchanged", path, c.name, held, heldBefore)
			}
		}
		// Oversize body inside the object itself.
		pad := strings.Replace(base, `"rrn":`, `"rrn_pad":"`+strings.Repeat("a", MaxBodyBytes)+`","rrn":`, 1)
		if code, raw := post(t, srv, path, pad); code != http.StatusRequestEntityTooLarge {
			t.Fatalf("%s oversize object: status %d: %s", path, code, raw)
		}
	}
	if st, _ := status(t, srv, "TRL2", "62"); st.State != "unknown" || st.Detail != "" {
		t.Fatalf("refused authorize left state %+v", st)
	}
	if st, _ := status(t, srv, "TRL1", "61"); st.State != issuer.StateHeld {
		t.Fatalf("refused reversals changed state %+v", st)
	}

	// A little trailing whitespace is still fine, and the reversal then works.
	code, raw := post(t, srv, "/reverse", rev+" \r\n\t ")
	_ = json.Unmarshal(raw, &out)
	if code != http.StatusOK || out.ResponseCode != "00" {
		t.Fatalf("clean reversal with trailing ws: %d %s", code, raw)
	}
	if _, held, _ := iss.CardSnapshot(testPAN); held != 0 {
		t.Fatalf("held %d after clean reversal", held)
	}
}

// A PAN-less reversal needs the key to be absent; "" or null must be refused
// and must leave the hold untouched (README "Recovery without the PAN").
func TestReverseEmptyOrNullPANIsNotPANless(t *testing.T) {
	iss := issuer.New(issuer.Config{Seed: 1})
	srv := httptest.NewServer((&Gateway{Issuer: iss}).Handler())
	defer srv.Close()
	resp, raw := post(t, srv, "/authorize", body(testPAN, 1_000_000, "71", "E71"))
	if resp != 200 {
		t.Fatalf("authorize: %d %s", resp, raw)
	}
	_, heldBefore, _ := iss.CardSnapshot(testPAN)
	base := panless(1_000_000, "71", "E71", nil)
	for name, b := range map[string]string{
		"empty": strings.Replace(base, "{", `{"pan":"",`, 1),
		"null":  strings.Replace(base, "{", `{"pan":null,`, 1),
	} {
		resp, raw := post(t, srv, "/reverse", b)
		if resp != http.StatusBadRequest {
			t.Fatalf("%s pan: want 400, got %d %s", name, resp, raw)
		}
		if _, held, _ := iss.CardSnapshot(testPAN); held != heldBefore {
			t.Fatalf("%s pan changed the hold: %d -> %d", name, heldBefore, held)
		}
	}
	if strings.Contains(base, `"pan"`) {
		t.Fatalf("PAN-less helper must omit the key: %s", base)
	}
	resp, raw = post(t, srv, "/reverse", base)
	var out TxnResponse
	_ = json.Unmarshal(raw, &out)
	if resp != 200 || out.ResponseCode != "00" {
		t.Fatalf("absent pan reversal: %d %s", resp, raw)
	}
	if _, held, _ := iss.CardSnapshot(testPAN); held != heldBefore-1_000_000 {
		t.Fatalf("absent-pan reversal did not release the hold")
	}
}
