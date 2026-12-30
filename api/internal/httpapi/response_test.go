package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestWriteSuccessEnvelopeAndRequestID(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/register", nil)
	req = req.WithContext(WithRequestID(req.Context(), fixedTestRequestID))
	rec := httptest.NewRecorder()

	WriteSuccess(rec, req, http.StatusCreated, map[string]any{"id": "1", "email": "user@example.com"})

	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201", rec.Code)
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	if got := rec.Header().Get(RequestIDHeader); got != fixedTestRequestID {
		t.Fatalf("X-Request-ID = %q, want %q", got, fixedTestRequestID)
	}
	var payload struct {
		Data map[string]any `json:"data"`
		Meta map[string]any `json:"meta"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if payload.Data["id"] != "1" || payload.Data["email"] != "user@example.com" {
		t.Fatalf("unexpected data: %#v", payload.Data)
	}
	if payload.Meta["requestId"] != fixedTestRequestID {
		t.Fatalf("meta.requestId = %v, want %q", payload.Meta["requestId"], fixedTestRequestID)
	}
	if len(payload.Data) != 2 {
		t.Fatalf("data = %#v, want only id and email", payload.Data)
	}
}

func TestWriteSuccessGeneratesRequestIDWithoutMiddleware(t *testing.T) {
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/test", nil)

	WriteSuccess(rec, req, http.StatusOK, map[string]any{"status": "ok"})

	headerID := rec.Header().Get(RequestIDHeader)
	if len(headerID) != 32 {
		t.Fatalf("generated X-Request-ID = %q, want 32 chars", headerID)
	}
	var payload struct {
		Meta map[string]any `json:"meta"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if payload.Meta["requestId"] != headerID {
		t.Fatalf("meta.requestId = %v, header = %q", payload.Meta["requestId"], headerID)
	}
}
