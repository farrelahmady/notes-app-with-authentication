package main

import (
	"encoding/json"
	"net/http"
	"os"

	"peo.local/app/internal/httpapi"
)

func healthHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"data": map[string]any{"status": "ok"},
		"meta": map[string]any{"requestId": httpapi.RequestIDFromContext(r.Context())},
	})
}

func main() {
	r := httpapi.NewRouter()
	r.Get("/api/v1/health", healthHandler)
	port := os.Getenv("API_PORT")
	if port == "" {
		port = "8080"
	}
	_ = http.ListenAndServe(":"+port, r)
}
