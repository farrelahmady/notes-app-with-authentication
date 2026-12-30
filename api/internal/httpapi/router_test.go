package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRouterJSONFallbacks(t *testing.T) {
	r := NewRouter()
	r.Get("/ok", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"data":{"status":"ok"}}`))
	})
	r.Get("/panic", func(w http.ResponseWriter, r *http.Request) {
		panic("internal panic detail")
	})

	cases := []struct {
		name    string
		method  string
		path    string
		status  int
		code    string
		message string
	}{
		{
			name:    "not found fallback",
			method:  http.MethodGet,
			path:    "/missing",
			status:  http.StatusNotFound,
			code:    "NOT_FOUND",
			message: "Data tidak ditemukan.",
		},
		{
			name:    "method not allowed fallback",
			method:  http.MethodPost,
			path:    "/ok",
			status:  http.StatusMethodNotAllowed,
			code:    "method_not_allowed",
			message: "Method not allowed.",
		},
		{
			name:    "panic recovery",
			method:  http.MethodGet,
			path:    "/panic",
			status:  http.StatusInternalServerError,
			code:    "INTERNAL_ERROR",
			message: "Internal server error.",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, tc.path, nil)
			req.Header.Set(RequestIDHeader, "client-provided")
			rec := httptest.NewRecorder()

			r.ServeHTTP(rec, req)

			if rec.Code != tc.status {
				t.Fatalf("status = %d, want %d; body=%s", rec.Code, tc.status, rec.Body.String())
			}
			if got := rec.Header().Get("Content-Type"); got != "application/json" {
				t.Fatalf("Content-Type = %q, want application/json", got)
			}
			headerID := rec.Header().Get(RequestIDHeader)
			if headerID == "" || headerID == "client-provided" || len(headerID) != 32 {
				t.Fatalf("unexpected X-Request-ID header: %q", headerID)
			}
			decoded := decodeEnvelope(t, rec.Body.Bytes())
			if decoded.Error["code"] != tc.code || decoded.Error["message"] != tc.message {
				t.Fatalf("unexpected envelope: %#v", decoded.Error)
			}
			if decoded.Error["requestId"] != headerID {
				t.Fatalf("body requestId = %v, header = %q", decoded.Error["requestId"], headerID)
			}
			if _, hasDetails := decoded.Error["details"]; hasDetails {
				t.Fatalf("%s response must not include details: %s", tc.name, rec.Body.String())
			}
			if tc.status == http.StatusInternalServerError && strings.Contains(rec.Body.String(), "internal panic detail") {
				t.Fatalf("500 response leaked panic detail: %s", rec.Body.String())
			}
		})
	}
}

func TestRouterServesRegisteredRouteWithRequestID(t *testing.T) {
	r := NewRouter()
	r.Get("/ok", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"requestId":"` + RequestIDFromContext(r.Context()) + `"}`))
	})

	req := httptest.NewRequest(http.MethodGet, "/ok", nil)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	headerID := rec.Header().Get(RequestIDHeader)
	if headerID == "" || !strings.Contains(rec.Body.String(), headerID) {
		t.Fatalf("handler did not receive middleware request ID; header=%q body=%s", headerID, rec.Body.String())
	}
}
