package httpapi

import (
	"net/http"

	"github.com/go-chi/chi/v5"
)

// NewRouter returns a chi router with the shared RequestID and RecoverJSON
// middleware plus JSON fallbacks for 404 and 405 responses.
func NewRouter() chi.Router {
	r := chi.NewRouter()
	r.Use(RequestID)
	r.Use(RecoverJSON)
	r.NotFound(func(w http.ResponseWriter, r *http.Request) {
		WriteError(w, r, NotFound())
	})
	r.MethodNotAllowed(func(w http.ResponseWriter, r *http.Request) {
		WriteError(w, r, MethodNotAllowed())
	})
	return r
}
