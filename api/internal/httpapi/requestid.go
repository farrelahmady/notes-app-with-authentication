package httpapi

import (
	"context"
	"net/http"

	"peo.local/app/internal/apierror"
)

// RequestIDHeader is the response header carrying the server-generated request
// identifier.
const RequestIDHeader = apierror.RequestIDHeader

// WithRequestID stores a request ID in ctx. The context key lives in the
// apierror package so the centralized error writer reads the same request ID.
func WithRequestID(ctx context.Context, id string) context.Context {
	return apierror.WithRequestID(ctx, id)
}

// RequestIDFromContext returns the request ID stored in ctx, or an empty string
// when none was set.
func RequestIDFromContext(ctx context.Context) string {
	return apierror.RequestIDFromContext(ctx)
}

func newRequestID() string {
	return apierror.NewRequestID()
}

// RequestID is the outermost middleware that generates a fresh request ID,
// ignores any client-supplied X-Request-ID, stores the ID in the request
// context, and writes it to the X-Request-ID response header.
func RequestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := newRequestID()
		w.Header().Set(RequestIDHeader, id)
		ctx := WithRequestID(r.Context(), id)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}
