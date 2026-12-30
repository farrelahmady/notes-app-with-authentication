package apierror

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

// WithRequestID stores a request ID in ctx. The httpapi request ID middleware
// uses the same context key through a thin compatibility wrapper so errors
// written by this package and by existing middleware share one requestId.
func WithRequestID(ctx context.Context, id string) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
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

// NewRequestID generates a non-empty 32-character hexadecimal ID from 16 bytes
// of crypto/rand. The fallback is only used if the OS random source fails and
// still returns a 32-character hex ID.
func NewRequestID() string {
	var buf [16]byte
	if _, err := rand.Read(buf[:]); err == nil {
		return hex.EncodeToString(buf[:])
	}
	seed := fmt.Sprintf("%d-%d", time.Now().UnixNano(), requestIDFallbackCounter.Add(1))
	sum := sha256.Sum256([]byte(seed))
	return hex.EncodeToString(sum[:16])
}

// EnsureRequestID returns the request ID already attached to r, or generates a
// fresh one when the request ID middleware is not active.
func EnsureRequestID(r *http.Request) string {
	if id := requestIDFromRequest(r); id != "" {
		return id
	}
	return NewRequestID()
}

func requestIDFromRequest(r *http.Request) string {
	if r == nil {
		return ""
	}
	return RequestIDFromContext(r.Context())
}
