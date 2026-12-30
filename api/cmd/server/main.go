package main

import (
	"encoding/json"
	"net/http"
	"os"

	"github.com/go-chi/chi/v5"
)

func healthHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"data": map[string]any{"status": "ok"},
		"meta": map[string]any{"requestId": r.Header.Get("X-Request-ID")},
	})
}

func main() {
	r := chi.NewRouter()
	r.Get("/api/v1/health", healthHandler)
	port := os.Getenv("API_PORT")
	if port == "" {
		port = "8080"
	}
	_ = http.ListenAndServe(":"+port, r)
}
