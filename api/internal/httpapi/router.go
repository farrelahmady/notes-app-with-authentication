package httpapi

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"peo.local/app/internal/apierror"
	"peo.local/app/internal/logging"
)

// NewRouter returns a chi router with the shared RequestID, safe request
// logging, and RecoverJSON middleware plus JSON error envelopes for unknown
// routes and unsupported methods. RequestLogger wraps RecoverJSON so panic
// responses are logged with their final 500 status.
func NewRouter() chi.Router {
	r := chi.NewRouter()
	r.Use(RequestID)
	r.Use(logging.RequestLogger)
	r.Use(RecoverJSON)
	r.NotFound(func(w http.ResponseWriter, r *http.Request) {
		apierror.WriteError(w, r, apierror.NotFoundError())
	})
	r.MethodNotAllowed(func(w http.ResponseWriter, r *http.Request) {
		apierror.WriteError(w, r, apierror.MethodNotAllowedError())
	})
	return r
}
