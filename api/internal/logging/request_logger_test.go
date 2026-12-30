package logging

import (
	"bytes"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"peo.local/app/internal/apierror"
)

const testRequestID = "0123456789abcdef0123456789abcdef"

func captureLogs(t *testing.T) *bytes.Buffer {
	t.Helper()
	var logs bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&logs)
	t.Cleanup(func() { log.SetOutput(previous) })
	return &logs
}

func TestRequestLoggerLogsOnlySafeRequestMetadata(t *testing.T) {
	logs := captureLogs(t)

	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			next.ServeHTTP(w, req.WithContext(apierror.WithRequestID(req.Context(), testRequestID)))
		})
	})
	r.Use(RequestLogger)
	r.Post("/api/v1/notes/{id}", func(w http.ResponseWriter, req *http.Request) {
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte("response-secret-value"))
	})

	req := httptest.NewRequest(
		http.MethodPost,
		"/api/v1/notes/note-path-secret?q=query-secret-value",
		strings.NewReader("body-secret-value"),
	)
	req.Header.Set("Authorization", "Bearer auth-secret-value")
	req.Header.Set("Cookie", "session=cookie-secret-value")
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201", rec.Code)
	}
	line := logs.String()
	for _, want := range []string{
		"request_id=" + testRequestID,
		"method=POST",
		`route="/api/v1/notes/{id}"`,
		"status=201",
		"duration_ms=",
	} {
		if !strings.Contains(line, want) {
			t.Fatalf("log line %q missing %q", line, want)
		}
	}
	for _, forbidden := range []string{
		"note-path-secret", "query-secret-value", "body-secret-value", "auth-secret-value",
		"cookie-secret-value", "response-secret-value", "Authorization", "Cookie",
	} {
		if strings.Contains(line, forbidden) {
			t.Fatalf("log line leaked %q: %s", forbidden, line)
		}
	}
}

func TestRequestLoggerHandlesImplicit200AndUnmatchedRoute(t *testing.T) {
	logs := captureLogs(t)

	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			next.ServeHTTP(w, req.WithContext(apierror.WithRequestID(req.Context(), testRequestID)))
		})
	})
	r.Use(RequestLogger)
	r.Get("/api/v1/health", func(w http.ResponseWriter, req *http.Request) {
		_, _ = w.Write([]byte(`{"data":{"status":"ok"}}`))
	})

	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/health", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("health status = %d, want 200", rec.Code)
	}
	if line := logs.String(); !strings.Contains(line, "status=200") || !strings.Contains(line, `route="/api/v1/health"`) {
		t.Fatalf("health log = %q, want implicit 200 and route template", line)
	}

	logs.Reset()
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/missing?q=raw-secret-query", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing status = %d, want 404", rec.Code)
	}
	missingLog := logs.String()
	if !strings.Contains(missingLog, "status=404") || !strings.Contains(missingLog, `route="unmatched"`) {
		t.Fatalf("missing-route log = %q, want unmatched route and 404", missingLog)
	}
	if strings.Contains(missingLog, "raw-secret-query") || strings.Contains(missingLog, "/api/v1/missing") {
		t.Fatalf("missing-route log leaked raw path or query: %s", missingLog)
	}
}
