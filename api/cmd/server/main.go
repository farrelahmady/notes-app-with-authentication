package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"strings"
	"time"

	"peo.local/app/internal/app"
	"peo.local/app/internal/migrate"
	"peo.local/app/internal/store"
)

func main() {
	dsn := strings.TrimSpace(os.Getenv("DATABASE_URL"))
	if dsn == "" {
		log.Fatal("DATABASE_URL is required")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	db, err := migrate.Open(ctx, dsn)
	if err != nil {
		log.Fatalf("open database: %v", err)
	}
	defer db.Close()

	r := app.NewRouter(store.New(db))
	port := os.Getenv("API_PORT")
	if port == "" {
		port = "8080"
	}
	if err := http.ListenAndServe(":"+port, r); err != nil {
		log.Fatalf("listen: %v", err)
	}
}
