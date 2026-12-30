package httpapi

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"peo.local/app/internal/apierror"
)

// NewRouter returns a chi router with the shared RequestID and RecoverJSON
// middleware plus JSON error envelopes for unknown routes and unsupported
// methods.
func NewRouter() chi.Router {
	r := chi.NewRouter()
	r.Use(RequestID)
	r.Use(RecoverJSON)
	r.NotFound(func(w http.ResponseWriter, r *http.Request) {
		apierror.WriteError(w, r, apierror.NotFoundError())
	})
	r.MethodNotAllowed(func(w http.ResponseWriter, r *http.Request) {
		apierror.WriteError(w, r, apierror.MethodNotAllowedError())
	})
	return r
}
