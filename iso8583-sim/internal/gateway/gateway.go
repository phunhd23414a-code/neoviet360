// Package gateway exposes the issuer over HTTP/JSON for hosts that only allow
// HTTP (for example Render's free tier). Every request is turned into real
// ISO 8583 bytes, unpacked again, answered by the issuer and packed back, so
// the HTTP path exercises exactly the same codec as the TCP path.
package gateway

import (
	"bytes"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/phunhd23414a-code/neoviet360/iso8583-sim/iso8583"
	"github.com/phunhd23414a-code/neoviet360/iso8583-sim/issuer"
)

// MaxBodyBytes caps request bodies.
const MaxBodyBytes = 8 << 10

// ictZone is Vietnam time (UTC+7, no DST); a fixed zone avoids needing tzdata.
var ictZone = time.FixedZone("ICT", 7*60*60)

// Gateway is the HTTP front end.
type Gateway struct {
	Issuer *issuer.Issuer
	Logger *slog.Logger
	Now    func() time.Time
	// Token, when non-empty, is a shared secret every route except
	// GET /health requires as "Authorization: Bearer <Token>". Empty keeps the
	// routes open (local demo).
	Token string
}

// TxnRequest is the JSON body of POST /authorize and POST /reverse.
type TxnRequest struct {
	PAN          string `json:"pan,omitempty"`
	AmountMinor  int64  `json:"amount_minor"`
	Currency     string `json:"currency"`
	STAN         string `json:"stan"`
	RRN          string `json:"rrn"`
	TerminalID   string `json:"terminal_id"`
	MerchantID   string `json:"merchant_id"`
	Expiry       string `json:"expiry"`
	OriginalSTAN string `json:"original_stan,omitempty"` // reversal only; defaults to stan

	// panSet records whether the body contained a "pan" key at all. Only an
	// absent key means a PAN-less reversal; "" or null is an invalid PAN.
	panSet bool
}

// UnmarshalJSON decodes strictly (unknown fields rejected) and remembers
// whether "pan" was present, so an empty or null pan is never mistaken for an
// intentionally omitted one.
func (t *TxnRequest) UnmarshalJSON(b []byte) error {
	type plain TxnRequest
	var keys map[string]json.RawMessage
	if err := json.Unmarshal(b, &keys); err != nil {
		return err
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	var p plain
	if err := dec.Decode(&p); err != nil {
		return err
	}
	*t = TxnRequest(p)
	_, t.panSet = keys["pan"]
	return nil
}

// TxnResponse is the JSON answer.
type TxnResponse struct {
	MTI          string            `json:"mti"`
	ResponseCode string            `json:"response_code"`
	ResponseText string            `json:"response_text"`
	Approved     bool              `json:"approved"`
	AuthCode     string            `json:"auth_code,omitempty"`
	RequestHex   string            `json:"request_hex"`
	ResponseHex  string            `json:"response_hex"`
	Fields       map[string]string `json:"fields"`
}

type errorBody struct {
	Error string `json:"error"`
}

// Handler returns the HTTP routes.
func (g *Gateway) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("POST /authorize", g.requireToken(func(w http.ResponseWriter, r *http.Request) { g.handle(w, r, "0100") }))
	mux.HandleFunc("POST /reverse", g.requireToken(func(w http.ResponseWriter, r *http.Request) { g.handle(w, r, "0400") }))
	mux.HandleFunc("POST /status", g.requireToken(g.status))
	return mux
}

// requireToken enforces the shared-secret bearer token when g.Token is set.
// Both sides are hashed before the constant-time compare so neither the
// content nor the length of the token leaks through timing.
func (g *Gateway) requireToken(next http.HandlerFunc) http.HandlerFunc {
	if g.Token == "" {
		return next
	}
	want := sha256.Sum256([]byte(g.Token))
	return func(w http.ResponseWriter, r *http.Request) {
		got, ok := bearer(r.Header.Get("Authorization"))
		sum := sha256.Sum256([]byte(got))
		if subtle.ConstantTimeCompare(sum[:], want[:]) != 1 || !ok {
			w.Header().Set("WWW-Authenticate", `Bearer realm="iso8583-sim"`)
			writeJSON(w, http.StatusUnauthorized, errorBody{Error: "unauthorized"})
			return
		}
		next(w, r)
	}
}

// bearer extracts the token from an "Authorization: Bearer <token>" value
// (scheme case-insensitive).
func bearer(h string) (string, bool) {
	const scheme = "bearer "
	if len(h) <= len(scheme) || !strings.EqualFold(h[:len(scheme)], scheme) {
		return "", false
	}
	return h[len(scheme):], true
}

func (g *Gateway) logger() *slog.Logger {
	if g.Logger != nil {
		return g.Logger
	}
	return slog.Default()
}

func (g *Gateway) now() time.Time {
	if g.Now != nil {
		return g.Now()
	}
	return time.Now()
}

// decodeJSON reads one strict JSON object into v; on failure it has already
// written the error response and returns false.
func decodeJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, MaxBodyBytes)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		writeBodyError(w, err, "invalid JSON body")
		return false
	}
	// The body must end right after the object: a second Decode has to hit a
	// clean io.EOF. dec.More() is not enough, because it reports false on any
	// read error (including the size limit) and on some invalid trailing bytes,
	// so a body with garbage or more than MaxBodyBytes of trailing whitespace
	// would otherwise reach the issuer.
	var extra json.RawMessage
	if err := dec.Decode(&extra); err != io.EOF {
		writeBodyError(w, err, "invalid JSON body: trailing data")
		return false
	}
	return true
}

// writeBodyError answers 413 when the body hit MaxBodyBytes, else 400.
func writeBodyError(w http.ResponseWriter, err error, msg string) {
	var tooBig *http.MaxBytesError
	if errors.As(err, &tooBig) {
		writeJSON(w, http.StatusRequestEntityTooLarge, errorBody{"request body too large"})
		return
	}
	writeJSON(w, http.StatusBadRequest, errorBody{msg})
}

// StatusRequest is the JSON body of POST /status. There is no PAN.
type StatusRequest struct {
	RRN  string `json:"rrn"`
	STAN string `json:"stan"`
}

// StatusResponse is a PAN-free view of one authorization, for reconciliation.
type StatusResponse struct {
	RRN          string `json:"rrn"`
	STAN         string `json:"stan"`
	State        string `json:"state"`            // held | reversed | declined | unknown
	Detail       string `json:"detail,omitempty"` // for unknown: reversal_received_first | stan_mismatch
	ResponseCode string `json:"response_code,omitempty"`
	AuthCode     string `json:"auth_code,omitempty"`
	AmountMinor  int64  `json:"amount_minor,omitempty"`
	Currency     string `json:"currency,omitempty"`
}

// status answers POST /status. It is read-only: it never places, releases or
// tombstones anything, and it is not subject to the chaos rate.
func (g *Gateway) status(w http.ResponseWriter, r *http.Request) {
	var in StatusRequest
	if !decodeJSON(w, r, &in) {
		return
	}
	stan, err := padNumeric("stan", in.STAN, 6)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, errorBody{err.Error()})
		return
	}
	rrn, err := padLeft("rrn", in.RRN, 12, '0')
	if err == nil {
		err = iso8583.Specs[37].Validate(rrn)
		if err != nil {
			err = errors.New("rrn must be 1..12 letters or digits")
		}
	}
	if err != nil {
		writeJSON(w, http.StatusBadRequest, errorBody{err.Error()})
		return
	}
	st := g.Issuer.Status(rrn, stan)
	out := StatusResponse{RRN: rrn, STAN: stan, ResponseCode: st.ResponseCode, AuthCode: st.AuthCode, Currency: st.Currency}
	switch st.State {
	case issuer.StateHeld, issuer.StateReversed, issuer.StateDeclined:
		out.State = st.State
	case issuer.StateTombstoned:
		out.State, out.Detail = "unknown", "reversal_received_first"
	case issuer.StateMismatch:
		out.State, out.Detail = "unknown", "stan_mismatch"
	default:
		out.State = "unknown"
	}
	if st.AmountField != "" {
		out.AmountMinor, _ = strconv.ParseInt(st.AmountField, 10, 64)
	}
	g.logger().Info("status query", "channel", "http", "rrn", rrn, "stan", stan, "state", out.State, "detail", out.Detail)
	writeJSON(w, http.StatusOK, out)
}

func (g *Gateway) handle(w http.ResponseWriter, r *http.Request, mti string) {
	var in TxnRequest
	if !decodeJSON(w, r, &in) {
		return
	}
	req, err := g.build(mti, in)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, errorBody{err.Error()})
		return
	}
	reqBytes, err := req.Pack()
	if err != nil {
		writeJSON(w, http.StatusBadRequest, errorBody{err.Error()})
		return
	}
	// Decode the wire bytes again so the issuer only ever sees what was on the wire.
	wireReq, err := iso8583.Unpack(reqBytes)
	if err != nil {
		g.logger().Error("gateway: request round-trip failed", "err_code", codecErr(err))
		writeJSON(w, http.StatusInternalServerError, errorBody{"internal codec error"})
		return
	}
	resp, err := g.Issuer.Handle(wireReq)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, errorBody{err.Error()})
		return
	}
	respBytes, err := resp.Pack()
	if err != nil {
		g.logger().Error("gateway: response pack failed", "err_code", codecErr(err))
		writeJSON(w, http.StatusInternalServerError, errorBody{"internal codec error"})
		return
	}
	wireResp, err := iso8583.Unpack(respBytes)
	if err != nil {
		g.logger().Error("gateway: response round-trip failed", "err_code", codecErr(err))
		writeJSON(w, http.StatusInternalServerError, errorBody{"internal codec error"})
		return
	}
	rc := wireResp.Fields[39]
	out := TxnResponse{
		MTI:          wireResp.MTI,
		ResponseCode: rc,
		ResponseText: issuer.ResponseText[rc],
		Approved:     rc == issuer.RCApproved,
		AuthCode:     wireResp.Fields[38],
		RequestHex:   iso8583.MaskedHex(reqBytes),
		ResponseHex:  iso8583.MaskedHex(respBytes),
		Fields:       MaskedFields(wireResp),
	}
	g.logger().Info("iso8583 exchange",
		"channel", "http",
		"req_mti", wireReq.MTI,
		"resp_mti", wireResp.MTI,
		"pan", iso8583.MaskPAN(wireReq.Fields[2]),
		"stan", wireReq.Fields[11],
		"rrn", wireReq.Fields[37],
		"amount_minor", wireReq.Fields[4],
		"rc", rc,
		"request_hex", out.RequestHex,
	)
	writeJSON(w, http.StatusOK, out)
}

// codecErr renders a codec error as content-free "code" or "code:field N",
// so internal-error logs never quote message bytes.
func codecErr(err error) string {
	code, field := iso8583.ErrorCode(err)
	if field > 0 {
		return fmt.Sprintf("%s:field %d", code, field)
	}
	return code
}

// MaskedFields renders a message's fields as strings keyed by field number,
// with the PAN masked.
func MaskedFields(m *iso8583.Message) map[string]string {
	out := make(map[string]string, len(m.Fields))
	for n, v := range m.Fields {
		if n == 2 {
			v = iso8583.MaskPAN(v)
		}
		out[strconv.Itoa(n)] = v
	}
	return out
}

func (g *Gateway) build(mti string, in TxnRequest) (*iso8583.Message, error) {
	if in.AmountMinor <= 0 || in.AmountMinor > 999_999_999_999 {
		return nil, errors.New("amount_minor must be between 1 and 999999999999")
	}
	currency := in.Currency
	if currency == "" {
		currency = iso8583.CurrencyVND
	}
	stan, err := padNumeric("stan", in.STAN, 6)
	if err != nil {
		return nil, err
	}
	rrn, err := padLeft("rrn", in.RRN, 12, '0')
	if err != nil {
		return nil, err
	}
	tid, err := padRight("terminal_id", in.TerminalID, 8)
	if err != nil {
		return nil, err
	}
	mid, err := padRight("merchant_id", in.MerchantID, 15)
	if err != nil {
		return nil, err
	}
	now := g.now()
	utc := now.UTC()
	local := now.In(ictZone)
	m := iso8583.NewMessage(mti)
	set := func(n int, v, name string) error {
		if err := m.Set(n, v); err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
		return nil
	}
	steps := []struct {
		n    int
		v    string
		name string
	}{
		{2, in.PAN, "pan"},
		{3, "000000", "processing_code"},
		{4, fmt.Sprintf("%012d", in.AmountMinor), "amount_minor"},
		{7, utc.Format("0102150405"), "transmission_time"},
		{11, stan, "stan"},
		{12, local.Format("150405"), "local_time"},
		{13, local.Format("0102"), "local_date"},
		{22, "010", "pos_entry_mode"}, // 01x = manual key entry (card-not-present)
		{37, rrn, "rrn"},
		{41, tid, "terminal_id"},
		{42, mid, "merchant_id"},
		{49, currency, "currency"},
	}
	for _, s := range steps {
		if s.n == 2 && mti == "0400" && !in.panSet {
			continue // PAN-less reversal for recovery: identified by RRN + STAN
		}
		if s.n == 2 && in.panSet && s.v == "" {
			return nil, errors.New("pan: must not be empty or null (omit the key for a PAN-less reversal)")
		}
		if err := set(s.n, s.v, s.name); err != nil {
			return nil, err
		}
	}
	if mti == "0100" {
		if in.Expiry == "" {
			return nil, errors.New("expiry is required (YYMM)")
		}
		if err := set(14, in.Expiry, "expiry"); err != nil {
			return nil, err
		}
	} else {
		if in.Expiry != "" {
			if err := set(14, in.Expiry, "expiry"); err != nil {
				return nil, err
			}
		}
		orig := in.OriginalSTAN
		if orig == "" {
			orig = in.STAN
		}
		origSTAN, err := padNumeric("original_stan", orig, 6)
		if err != nil {
			return nil, err
		}
		// MTI(4) + STAN(6) + original date/time (unknown here: zeros) + 2 x 11-digit institution ids.
		if err := set(90, "0100"+origSTAN+strings.Repeat("0", 32), "original_data"); err != nil {
			return nil, err
		}
	}
	return m, nil
}

func padNumeric(name, v string, n int) (string, error) {
	if v == "" || len(v) > n {
		return "", fmt.Errorf("%s must be 1..%d digits", name, n)
	}
	for i := 0; i < len(v); i++ {
		if v[i] < '0' || v[i] > '9' {
			return "", fmt.Errorf("%s must be 1..%d digits", name, n)
		}
	}
	return strings.Repeat("0", n-len(v)) + v, nil
}

func padLeft(name, v string, n int, pad byte) (string, error) {
	if v == "" || len(v) > n {
		return "", fmt.Errorf("%s must be 1..%d characters", name, n)
	}
	return strings.Repeat(string(pad), n-len(v)) + v, nil
}

func padRight(name, v string, n int) (string, error) {
	if v == "" || len(v) > n {
		return "", fmt.Errorf("%s must be 1..%d characters", name, n)
	}
	return v + strings.Repeat(" ", n-len(v)), nil
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
