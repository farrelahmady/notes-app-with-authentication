package httpapi

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"sync/atomic"
	"time"
)

// RequestIDHeader is the response header carrying the server-generated request
// identifier.
const RequestIDHeader = "X-Request-ID"

type requestIDContextKey struct{}

var requestIDFallbackCounter atomic.Uint64

// WithRequestID stores a request ID in ctx.
func WithRequestID(ctx context.Context, id string) context.Context {
	return context.WithValue(ctx, requestIDContextKey{}, id)
}

// RequestIDFromContext returns the request ID stored in ctx, or an empty string
// when none was set.
func RequestIDFromContext(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	id, _ := ctx.Value(requestIDContextKey{}).(string)
	return id
}

// newRequestID generates a non-empty 32-character hexadecimal ID from 16 bytes
// of crypto/rand. The fallback is only used if the OS random source fails and
// still returns a 32-character hex ID.
func newRequestID() string {
	var buf [16]byte
	if _, err := rand.Read(buf[:]); err == nil {
		return hex.EncodeToString(buf[:])
	}
	seed := fmt.Sprintf("%d-%d", time.Now().UnixNano(), requestIDFallbackCounter.Add(1))
	sum := sha256.Sum256([]byte(seed))
	return hex.EncodeToString(sum[:16])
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
