package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"peo.local/app/internal/app"
	"peo.local/app/internal/httpapi"
)

func TestHealthRouteUsesRequestIDFromMiddleware(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/v1/health", nil)
	rec := httptest.NewRecorder()

	app.NewRouter(nil).ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	headerID := rec.Header().Get(httpapi.RequestIDHeader)
	if len(headerID) != 32 {
		t.Fatalf("X-Request-ID = %q, want 32 chars", headerID)
	}
	var payload struct {
		Data map[string]any `json:"data"`
		Meta map[string]any `json:"meta"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if payload.Meta["requestId"] != headerID {
		t.Fatalf("meta.requestId = %v, want %q", payload.Meta["requestId"], headerID)
	}
	if payload.Data["status"] != "ok" {
		t.Fatalf("data.status = %v, want ok", payload.Data["status"])
	}
}
