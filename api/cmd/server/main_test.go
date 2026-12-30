package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"peo.local/app/internal/httpapi"
)

func TestHealthHandlerUsesRequestIDFromContext(t *testing.T) {
	const requestID = "0123456789abcdef0123456789abcdef"
	req := httptest.NewRequest(http.MethodGet, "/api/v1/health", nil)
	req = req.WithContext(httpapi.WithRequestID(context.Background(), requestID))
	rec := httptest.NewRecorder()

	healthHandler(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	var payload struct {
		Data map[string]any `json:"data"`
		Meta map[string]any `json:"meta"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if payload.Meta["requestId"] != requestID {
		t.Fatalf("meta.requestId = %v, want %q", payload.Meta["requestId"], requestID)
	}
	if payload.Data["status"] != "ok" {
		t.Fatalf("data.status = %v, want ok", payload.Data["status"])
	}
}
