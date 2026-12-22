package gateway

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/phunhd23414a-code/neoviet360/iso8583-sim/issuer"
)

const simToken = "test-shared-secret-0123456789"

func doReq(t *testing.T, srv *httptest.Server, method, path, authz, body string) (int, string, http.Header) {
	t.Helper()
	req, err := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	if authz != "" {
		req.Header.Set("Authorization", authz)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b), resp.Header
}

func TestTokenRequiredWhenConfigured(t *testing.T) {
	iss := issuer.New(issuer.Config{Now: fixedNow})
	srv := httptest.NewServer((&Gateway{Issuer: iss, Now: fixedNow, Token: simToken}).Handler())
	defer srv.Close()

	routes := []struct{ path, body string }{
		{"/authorize", body(testPAN, 1000, "1", "TOK1")},
		{"/reverse", body(testPAN, 1000, "2", "TOK2")},
		{"/status", `{"rrn":"TOK1","stan":"1"}`},
	}
	bad := []string{
		"",
		"Bearer",
		"Bearer ",
		"Bearer wrong",
		"Bearer " + simToken + "x",
		"Bearer " + simToken[:len(simToken)-1],
		"Basic " + simToken,
		simToken,
	}
	for _, rt := range routes {
		for _, h := range bad {
			code, b, hdr := doReq(t, srv, http.MethodPost, rt.path, h, rt.body)
			if code != http.StatusUnauthorized {
				t.Fatalf("%s with Authorization %q: HTTP %d %s", rt.path, h, code, b)
			}
			if strings.TrimSpace(b) != `{"error":"unauthorized"}` || !strings.HasPrefix(hdr.Get("WWW-Authenticate"), "Bearer") {
				t.Fatalf("%s: 401 body %q header %q", rt.path, b, hdr.Get("WWW-Authenticate"))
			}
		}
	}
	// Rejected requests reach nothing: no hold, no tombstone.
	if _, held, _ := iss.CardSnapshot(testPAN); held != 0 {
		t.Fatalf("held %d after unauthorized calls", held)
	}
	if a, tb := iss.Records(); a+tb != 0 {
		t.Fatalf("records %d+%d after unauthorized calls", a, tb)
	}

	for _, h := range []string{"Bearer " + simToken, "bearer " + simToken} {
		for _, rt := range routes {
			if code, b, _ := doReq(t, srv, http.MethodPost, rt.path, h, rt.body); code != http.StatusOK {
				t.Fatalf("%s with valid token (%q): HTTP %d %s", rt.path, h[:7], code, b)
			}
		}
	}
	// /health stays open.
	if code, _, _ := doReq(t, srv, http.MethodGet, "/health", "", ""); code != http.StatusOK {
		t.Fatalf("/health without token: HTTP %d", code)
	}
}

func TestNoTokenKeepsRoutesOpen(t *testing.T) {
	srv, _, _ := newServer(t)
	if code, b, _ := doReq(t, srv, http.MethodPost, "/authorize", "", body(testPAN, 1000, "1", "OPEN1")); code != http.StatusOK {
		t.Fatalf("HTTP %d %s", code, b)
	}
	if code, b, _ := doReq(t, srv, http.MethodPost, "/status", "Bearer anything", `{"rrn":"OPEN1","stan":"1"}`); code != http.StatusOK {
		t.Fatalf("HTTP %d %s", code, b)
	}
}
