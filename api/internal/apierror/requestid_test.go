package apierror

import (
	"context"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRequestIDContextRoundTrip(t *testing.T) {
	ctx := WithRequestID(context.Background(), fixedTestRequestID)
	if got := RequestIDFromContext(ctx); got != fixedTestRequestID {
		t.Fatalf("RequestIDFromContext = %q, want %q", got, fixedTestRequestID)
	}
	if got := RequestIDFromContext(context.Background()); got != "" {
		t.Fatalf("empty context request ID = %q, want empty", got)
	}
	if got := RequestIDFromContext(nil); got != "" {
		t.Fatalf("nil context request ID = %q, want empty", got)
	}
	if got := RequestIDFromContext(WithRequestID(nil, "id")); got != "id" {
		t.Fatalf("nil parent context request ID = %q, want id", got)
	}
}

func TestNewRequestIDIsHexAndUnique(t *testing.T) {
	first := NewRequestID()
	second := NewRequestID()
	if len(first) != 32 {
		t.Fatalf("request ID length = %d, want 32", len(first))
	}
	if _, err := hex.DecodeString(first); err != nil {
		t.Fatalf("request ID is not hex: %v", err)
	}
	if first == second {
		t.Fatal("two generated request IDs must differ")
	}
}

func TestEnsureRequestIDUsesContextOrGenerates(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	if got := EnsureRequestID(req); len(got) != 32 {
		t.Fatalf("generated request ID = %q, want 32 chars", got)
	}

	req = req.WithContext(WithRequestID(req.Context(), fixedTestRequestID))
	if got := EnsureRequestID(req); got != fixedTestRequestID {
		t.Fatalf("EnsureRequestID = %q, want %q", got, fixedTestRequestID)
	}
	if got := EnsureRequestID(nil); len(got) != 32 {
		t.Fatalf("EnsureRequestID(nil) = %q, want 32 chars", got)
	}
}
