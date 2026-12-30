package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"strings"
	"time"

	"peo.local/app/internal/app"
	"peo.local/app/internal/config"
	"peo.local/app/internal/migrate"
	"peo.local/app/internal/notes"
	"peo.local/app/internal/store"
)

func main() {
	dsn := strings.TrimSpace(os.Getenv("DATABASE_URL"))
	if dsn == "" {
		log.Fatal("DATABASE_URL is required")
	}
	sessionConfig, err := config.LoadSessionConfig()
	if err != nil {
		log.Fatalf("load session config: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	db, err := migrate.Open(ctx, dsn)
	if err != nil {
		log.Fatalf("open database: %v", err)
	}
	defer db.Close()

	r := app.NewRouterWithConfig(store.New(db), sessionConfig, notes.NewPostgresStore(db))
	port := os.Getenv("API_PORT")
	if port == "" {
		port = "8080"
	}
	if err := http.ListenAndServe(":"+port, r); err != nil {
		log.Fatalf("listen: %v", err)
	}
}
