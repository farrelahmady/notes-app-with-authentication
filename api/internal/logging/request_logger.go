// Package logging provides privacy-preserving request logging middleware for
// the API server.
package logging

import (
	"log"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"peo.local/app/internal/apierror"
)

// RequestLogger emits one structured metadata log line per HTTP request. It
// deliberately logs only the method, matched route template, response status,
// latency, and request ID. The raw URL and query string, request/response
// headers (including Authorization and Cookie), and request/response bodies
// are never passed to the logger, so passwords, password hashes, session
// tokens, cookies, and other credentials cannot be recorded.
func RequestLogger(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started := time.Now()
		recorder := &statusRecorder{ResponseWriter: w, status: http.StatusOK}

		defer func() {
			route := "unmatched"
			if routeCtx := chi.RouteContext(r.Context()); routeCtx != nil {
				if pattern := routeCtx.RoutePattern(); pattern != "" {
					route = pattern
				}
			}
			log.Printf(
				"request_id=%s method=%s route=%q status=%d duration_ms=%d",
				apierror.RequestIDFromContext(r.Context()),
				r.Method,
				route,
				recorder.status,
				time.Since(started).Milliseconds(),
			)
		}()

		next.ServeHTTP(recorder, r)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status      int
	wroteHeader bool
}

func (s *statusRecorder) WriteHeader(status int) {
	if s.wroteHeader {
		return
	}
	s.wroteHeader = true
	s.status = status
	s.ResponseWriter.WriteHeader(status)
}

func (s *statusRecorder) Write(body []byte) (int, error) {
	if !s.wroteHeader {
		s.WriteHeader(http.StatusOK)
	}
	return s.ResponseWriter.Write(body)
}
