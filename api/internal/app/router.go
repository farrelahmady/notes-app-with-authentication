// Package app wires the HTTP router, middleware, and endpoint handlers for the
// API server.
package app

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"peo.local/app/internal/auth"
	"peo.local/app/internal/httpapi"
)

// NewRouter builds the application chi router with shared middleware and all
// public API routes.
func NewRouter(users auth.UserRepository) chi.Router {
	r := httpapi.NewRouter()

	r.Get("/api/v1/health", healthHandler)
	authHandler := auth.NewHandler(auth.NewService(users))
	r.Post("/api/v1/auth/register", authHandler.Register)

	return r
}

func healthHandler(w http.ResponseWriter, r *http.Request) {
	httpapi.WriteSuccess(w, r, http.StatusOK, map[string]any{"status": "ok"})
}
