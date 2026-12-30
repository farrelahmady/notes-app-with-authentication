package httpapi

import (
	"fmt"
	"log"
	"net/http"
	"runtime/debug"

	"peo.local/app/internal/apierror"
)

// RecoverJSON recovers from panics in downstream handlers. The panic value and
// stack trace are logged internally with the request ID, while the client
// receives only the generic 500 error envelope.
func RecoverJSON(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				requestID := apierror.EnsureRequestID(r)
				r = r.WithContext(apierror.WithRequestID(r.Context(), requestID))
				log.Printf("request_id=%s panic recovered: %v\n%s", requestID, rec, debug.Stack())
				apierror.WriteError(w, r, apierror.InternalError(fmt.Errorf("panic: %v", rec)))
			}
		}()
		next.ServeHTTP(w, r)
	})
}
