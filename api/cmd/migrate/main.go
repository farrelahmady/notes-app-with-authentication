package main

import (
	"context"
	"fmt"
	"os"
	"time"

	"peo.local/app/internal/migrate"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: migrate up|status")
		os.Exit(2)
	}
	command := os.Args[1]
	databaseURL := os.Getenv("DATABASE_URL")
	dir := os.Getenv("MIGRATIONS_DIR")
	if dir == "" {
		dir = "migrations"
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	db, err := migrate.Open(ctx, databaseURL)
	if err != nil {
		fmt.Fprintln(os.Stderr, "migrate:", err)
		os.Exit(1)
	}
	defer db.Close()

	switch command {
	case "up":
		applied, err := migrate.Up(ctx, db, dir)
		if err != nil {
			fmt.Fprintln(os.Stderr, "migrate up:", err)
			os.Exit(1)
		}
		if len(applied) == 0 {
			fmt.Println("migrate up: no pending migrations")
			return
		}
		for _, migration := range applied {
			fmt.Printf("migrate up: applied %06d %s\n", migration.Version, migration.Name)
		}
	case "status":
		statuses, err := migrate.Status(ctx, db, dir)
		if err != nil {
			fmt.Fprintln(os.Stderr, "migrate status:", err)
			os.Exit(1)
		}
		for _, status := range statuses {
			state := "pending"
			if status.Applied {
				state = "applied"
			}
			fmt.Printf("%06d %s %s\n", status.Version, status.Name, state)
		}
		latest := statuses[len(statuses)-1]
		state := "pending"
		if latest.Applied {
			state = "applied"
		}
		fmt.Printf("latest: %06d %s %s\n", latest.Version, latest.Name, state)
	default:
		fmt.Fprintf(os.Stderr, "unknown migration command %q\nusage: migrate up|status\n", command)
		os.Exit(2)
	}
}
