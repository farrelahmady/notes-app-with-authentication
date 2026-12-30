package httpapi

import (
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRequestIDMiddlewareGeneratesServerID(t *testing.T) {
	var seenContextID string
	var seenHeaderID string
	handler := RequestID(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenContextID = RequestIDFromContext(r.Context())
		seenHeaderID = w.Header().Get(RequestIDHeader)
		w.WriteHeader(http.StatusNoContent)
	}))

	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	req.Header.Set(RequestIDHeader, "attacker-supplied-id")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	headerID := rec.Header().Get(RequestIDHeader)
	if headerID == "" {
		t.Fatal("X-Request-ID header must be set")
	}
	if headerID == "attacker-supplied-id" {
		t.Fatal("middleware must not trust client-supplied request ID")
	}
	if len(headerID) != 32 {
		t.Fatalf("request ID length = %d, want 32 hex chars", len(headerID))
	}
	if _, err := hex.DecodeString(headerID); err != nil {
		t.Fatalf("request ID is not hex: %v", err)
	}
	if seenContextID != headerID {
		t.Fatalf("context request ID = %q, header = %q", seenContextID, headerID)
	}
	if seenHeaderID != headerID {
		t.Fatalf("header during handler = %q, final header = %q", seenHeaderID, headerID)
	}

	secondRec := httptest.NewRecorder()
	handler.ServeHTTP(secondRec, httptest.NewRequest(http.MethodGet, "/test", nil))
	if secondRec.Header().Get(RequestIDHeader) == headerID {
		t.Fatal("each request must receive a fresh request ID")
	}
}
