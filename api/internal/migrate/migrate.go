// Package migrate implements the repository's forward-only SQL migration runner.
package migrate

import (
	"context"
	"database/sql"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"

	_ "github.com/lib/pq"
)

// Migration describes one immutable forward migration file.
type Migration struct {
	Version  int64
	Name     string
	Filename string
	Path     string
}

// MigrationStatus describes whether a migration version has been applied.
type MigrationStatus struct {
	Migration
	Applied bool
}

var (
	upFileRe = regexp.MustCompile(`^(\d+)_([A-Za-z0-9_-]+)\.up\.sql$`)
	metaFile = "schema_migrations.sql"
)

func openAndPing(ctx context.Context, dsn string) (*sql.DB, error) {
	db, err := sql.Open("postgres", dsn)
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("ping database: %w", err)
	}
	return db, nil
}

func urlWithoutSSLMode(dsn string) (string, bool) {
	parsed, err := url.Parse(dsn)
	if err != nil || (parsed.Scheme != "postgres" && parsed.Scheme != "postgresql") {
		return "", false
	}
	query := parsed.Query()
	if query.Get("sslmode") != "" {
		return "", false
	}
	query.Set("sslmode", "disable")
	parsed.RawQuery = query.Encode()
	return parsed.String(), true
}

// Open opens and verifies a PostgreSQL connection using the provided DSN.
// When sslmode is not specified and the server does not enable SSL, it retries
// with sslmode=disable so local ephemeral PostgreSQL URLs work without extra config.
func Open(ctx context.Context, databaseURL string) (*sql.DB, error) {
	if strings.TrimSpace(databaseURL) == "" {
		return nil, fmt.Errorf("DATABASE_URL is required")
	}
	db, err := openAndPing(ctx, databaseURL)
	if err == nil {
		return db, nil
	}
	if strings.Contains(strings.ToLower(err.Error()), "ssl is not enabled") {
		if disabledDSN, ok := urlWithoutSSLMode(databaseURL); ok {
			retryDB, retryErr := openAndPing(ctx, disabledDSN)
			if retryErr == nil {
				return retryDB, nil
			}
			return nil, retryErr
		}
	}
	return nil, err
}

// Load discovers forward migrations in dir and returns them ordered by version.
func Load(dir string) ([]Migration, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, fmt.Errorf("read migrations directory %q: %w", dir, err)
	}
	var migrations []Migration
	seen := map[int64]string{}
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		match := upFileRe.FindStringSubmatch(entry.Name())
		if match == nil {
			continue
		}
		version, err := strconv.ParseInt(match[1], 10, 64)
		if err != nil {
			return nil, fmt.Errorf("parse migration version %q: %w", entry.Name(), err)
		}
		if version <= 0 {
			return nil, fmt.Errorf("migration version must be positive: %q", entry.Name())
		}
		if previous, exists := seen[version]; exists {
			return nil, fmt.Errorf("duplicate migration version %d in %q and %q", version, previous, entry.Name())
		}
		seen[version] = entry.Name()
		migrations = append(migrations, Migration{
			Version:  version,
			Name:     match[2],
			Filename: entry.Name(),
			Path:     filepath.Join(dir, entry.Name()),
		})
	}
	sort.Slice(migrations, func(i, j int) bool {
		return migrations[i].Version < migrations[j].Version
	})
	if len(migrations) == 0 {
		return nil, fmt.Errorf("no migrations found in %q", dir)
	}
	return migrations, nil
}

func ensureMetadata(ctx context.Context, db *sql.DB, dir string) error {
	raw, err := os.ReadFile(filepath.Join(dir, metaFile))
	if err != nil {
		return fmt.Errorf("read migration metadata schema: %w", err)
	}
	if _, err := db.ExecContext(ctx, string(raw)); err != nil {
		return fmt.Errorf("ensure migration metadata table: %w", err)
	}
	return nil
}

func appliedVersions(ctx context.Context, db *sql.DB) (map[int64]bool, error) {
	var exists bool
	if err := db.QueryRowContext(ctx, `SELECT to_regclass('schema_migrations') IS NOT NULL`).Scan(&exists); err != nil {
		return nil, fmt.Errorf("check migration metadata table: %w", err)
	}
	applied := map[int64]bool{}
	if !exists {
		return applied, nil
	}
	rows, err := db.QueryContext(ctx, `SELECT version FROM schema_migrations`)
	if err != nil {
		return nil, fmt.Errorf("query applied migrations: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var version int64
		if err := rows.Scan(&version); err != nil {
			return nil, fmt.Errorf("scan applied migration: %w", err)
		}
		applied[version] = true
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate applied migrations: %w", err)
	}
	return applied, nil
}

// Up applies all pending migrations in version order and records each version.
// It returns only the migrations applied by this call.
func Up(ctx context.Context, db *sql.DB, dir string) ([]Migration, error) {
	migrations, err := Load(dir)
	if err != nil {
		return nil, err
	}
	if err := ensureMetadata(ctx, db, dir); err != nil {
		return nil, err
	}
	applied, err := appliedVersions(ctx, db)
	if err != nil {
		return nil, err
	}

	var newlyApplied []Migration
	for _, migration := range migrations {
		if applied[migration.Version] {
			continue
		}
		raw, err := os.ReadFile(migration.Path)
		if err != nil {
			return nil, fmt.Errorf("read migration %s: %w", migration.Filename, err)
		}
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			return nil, fmt.Errorf("begin migration %s: %w", migration.Filename, err)
		}
		if _, err := tx.ExecContext(ctx, string(raw)); err != nil {
			_ = tx.Rollback()
			return nil, fmt.Errorf("apply migration %s: %w", migration.Filename, err)
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO schema_migrations (version, name) VALUES ($1, $2)`,
			migration.Version, migration.Name,
		); err != nil {
			_ = tx.Rollback()
			return nil, fmt.Errorf("record migration %s: %w", migration.Filename, err)
		}
		if err := tx.Commit(); err != nil {
			return nil, fmt.Errorf("commit migration %s: %w", migration.Filename, err)
		}
		newlyApplied = append(newlyApplied, migration)
	}
	return newlyApplied, nil
}

// Status reports all discovered migrations with their applied state.
func Status(ctx context.Context, db *sql.DB, dir string) ([]MigrationStatus, error) {
	migrations, err := Load(dir)
	if err != nil {
		return nil, err
	}
	applied, err := appliedVersions(ctx, db)
	if err != nil {
		return nil, err
	}
	statuses := make([]MigrationStatus, 0, len(migrations))
	for _, migration := range migrations {
		statuses = append(statuses, MigrationStatus{
			Migration: migration,
			Applied:   applied[migration.Version],
		})
	}
	return statuses, nil
}
