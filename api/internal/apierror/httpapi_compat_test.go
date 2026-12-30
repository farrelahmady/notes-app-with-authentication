package apierror_test

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"peo.local/app/internal/apierror"
	"peo.local/app/internal/httpapi"
)

func TestWriteUsesRequestIDFromExistingHTTPAPIContext(t *testing.T) {
	const wantID = "fedcba9876543210fedcba9876543210"
	req := httptest.NewRequest(http.MethodGet, "/api/v1/test", nil)
	req = req.WithContext(httpapi.WithRequestID(req.Context(), wantID))
	rec := httptest.NewRecorder()

	apierror.Write(rec, req, http.StatusNotFound, apierror.NotFound())

	if got := rec.Header().Get(httpapi.RequestIDHeader); got != wantID {
		t.Fatalf("X-Request-ID = %q, want %q", got, wantID)
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
}
