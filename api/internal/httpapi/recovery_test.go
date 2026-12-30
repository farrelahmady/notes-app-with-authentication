package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRecoverJSONReturnsSanitized500(t *testing.T) {
	handler := RequestID(RecoverJSON(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		panic("SQL SELECT password FROM users")
	})))

	req := httptest.NewRequest(http.MethodGet, "/panic", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", rec.Code)
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	headerID := rec.Header().Get(RequestIDHeader)
	if headerID == "" {
		t.Fatal("X-Request-ID header must be present")
	}
	body := rec.Body.String()
	for _, leaked := range []string{"SQL", "SELECT", "password", "panic", "goroutine"} {
		if strings.Contains(body, leaked) {
			t.Fatalf("panic response leaked %q: %s", leaked, body)
		}
	}
	decoded := decodeEnvelope(t, rec.Body.Bytes())
	if decoded.Error["code"] != "INTERNAL_ERROR" || decoded.Error["message"] != "Internal server error." {
		t.Fatalf("unexpected panic envelope: %#v", decoded.Error)
	}
	if decoded.Error["requestId"] != headerID {
		t.Fatalf("body requestId = %v, header = %q", decoded.Error["requestId"], headerID)
	}
	if _, hasDetails := decoded.Error["details"]; hasDetails {
		t.Fatalf("panic response must not include details: %s", body)
	}
}

func TestRecoverJSONGeneratesRequestIDWithoutMiddleware(t *testing.T) {
	handler := RecoverJSON(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		panic("boom")
	}))

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/panic", nil))

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", rec.Code)
	}
	headerID := rec.Header().Get(RequestIDHeader)
	if len(headerID) != 32 {
		t.Fatalf("request ID = %q, want 32 chars", headerID)
	}
	decoded := decodeEnvelope(t, rec.Body.Bytes())
	if decoded.Error["requestId"] != headerID {
		t.Fatalf("body requestId = %v, header = %q", decoded.Error["requestId"], headerID)
	}
}
