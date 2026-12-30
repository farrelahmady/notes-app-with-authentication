// Package app wires the HTTP router, middleware, and endpoint handlers for the
// API server.
package app

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"peo.local/app/internal/auth"
	"peo.local/app/internal/config"
	"peo.local/app/internal/httpapi"
	"peo.local/app/internal/notes"
)

// NewRouter builds the application chi router with shared middleware and all
// public API routes, loading session cookie and TTL configuration from the
// process environment. Invalid session configuration falls back to defaults;
// the server entrypoint validates configuration before calling this function.
func NewRouter(users auth.UserRepository, noteStores ...notes.Store) chi.Router {
	cfg, err := config.LoadSessionConfig()
	if err != nil {
		cfg = config.SessionConfig{
			TTL:          config.DefaultSessionTTL,
			CookieSecure: config.DefaultCookieSecure,
		}
	}
	return NewRouterWithConfig(users, cfg, noteStores...)
}

// NewRouterWithConfig builds the application chi router with an explicit
// session configuration. Public auth routes remain outside RequireSession;
// protected auth and note read routes are registered on a dedicated chi group.
// The optional noteStores argument supplies the notes repository for existing
// wiring; when omitted, a repository also implementing notes.Store is used.
func NewRouterWithConfig(users auth.UserRepository, cfg config.SessionConfig, noteStores ...notes.Store) chi.Router {
	r := httpapi.NewRouter()

	r.Get("/api/v1/health", healthHandler)
	service := auth.NewService(users, auth.WithSessionConfig(cfg))
	authHandler := auth.NewHandler(service)
	r.Post("/api/v1/auth/register", authHandler.Register)
	r.Post("/api/v1/auth/login", authHandler.Login)
	notesHandler := notes.NewHandler(resolveNotesStore(users, noteStores))

	sessions, _ := users.(auth.ActiveSessionRepository)
	r.Group(func(r chi.Router) {
		r.Use(auth.RequireSession(sessions))
		r.Get("/api/v1/auth/me", authHandler.Session)
		// Alias kompatibilitas untuk klien lama; perilaku dan respons identik.
		r.Get("/api/v1/auth/session", authHandler.Session)
		r.Post("/api/v1/auth/logout", authHandler.Logout)
		r.Get("/api/v1/notes", notesHandler.List)
		r.Post("/api/v1/notes", notesHandler.Create)
		r.Get("/api/v1/notes/{id}", notesHandler.Get)
		r.Put("/api/v1/notes/{id}", notesHandler.Update)
		r.Patch("/api/v1/notes/{id}", notesHandler.Update)
		r.Delete("/api/v1/notes/{id}", notesHandler.Delete)
	})

	return r
}

func resolveNotesStore(users auth.UserRepository, supplied []notes.Store) notes.Store {
	for _, store := range supplied {
		if store != nil {
			return store
		}
	}
	if store, ok := users.(notes.Store); ok {
		return store
	}
	return nil
}

func healthHandler(w http.ResponseWriter, r *http.Request) {
	httpapi.WriteSuccess(w, r, http.StatusOK, map[string]any{"status": "ok"})
}
