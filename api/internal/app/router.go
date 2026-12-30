// Package app wires the HTTP router, middleware, and endpoint handlers for the
// API server.
package app

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"peo.local/app/internal/auth"
	"peo.local/app/internal/config"
	"peo.local/app/internal/httpapi"
)

// NewRouter builds the application chi router with shared middleware and all
// public API routes, loading session cookie and TTL configuration from the
// process environment. Invalid session configuration falls back to defaults;
// the server entrypoint validates configuration before calling this function.
func NewRouter(users auth.UserRepository) chi.Router {
	cfg, err := config.LoadSessionConfig()
	if err != nil {
		cfg = config.SessionConfig{
			TTL:          config.DefaultSessionTTL,
			CookieSecure: config.DefaultCookieSecure,
		}
	}
	return NewRouterWithConfig(users, cfg)
}

// NewRouterWithConfig builds the application chi router with an explicit
// session configuration. Public auth routes remain outside RequireSession;
// protected auth routes are registered on a dedicated chi group.
func NewRouterWithConfig(users auth.UserRepository, cfg config.SessionConfig) chi.Router {
	r := httpapi.NewRouter()

	r.Get("/api/v1/health", healthHandler)
	service := auth.NewService(users, auth.WithSessionConfig(cfg))
	authHandler := auth.NewHandler(service)
	r.Post("/api/v1/auth/register", authHandler.Register)
	r.Post("/api/v1/auth/login", authHandler.Login)

	sessions, _ := users.(auth.ActiveSessionRepository)
	r.Group(func(r chi.Router) {
		r.Use(auth.RequireSession(sessions))
		r.Get("/api/v1/auth/session", authHandler.Session)
		r.Post("/api/v1/auth/logout", authHandler.Logout)
	})

	return r
}

func healthHandler(w http.ResponseWriter, r *http.Request) {
	httpapi.WriteSuccess(w, r, http.StatusOK, map[string]any{"status": "ok"})
}
