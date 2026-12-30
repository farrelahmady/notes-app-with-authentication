// Package store provides PostgreSQL persistence for application users and
// server-side sessions. It accepts only password hashes and session token
// digests; raw passwords and raw session tokens never enter this layer.
package store

import (
	"database/sql"
	"strings"
	"time"
)

// Store is a PostgreSQL-backed repository for users and sessions.
type Store struct {
	db *sql.DB
}

// New returns a Store using the provided PostgreSQL database handle.
func New(db *sql.DB) *Store {
	return &Store{db: db}
}

// User is a persisted user row. PasswordHash contains only the encoded
// password hash, never a raw password.
type User struct {
	ID           int64
	Email        string
	PasswordHash string
	CreatedAt    time.Time
	UpdatedAt    time.Time
}

// Session is a persisted session row. TokenHash contains the lowercase hex
// encoding of the 32-byte SHA-256 token digest; raw session tokens are never
// stored.
type Session struct {
	ID        int64
	UserID    int64
	TokenHash string
	ExpiresAt time.Time
	CreatedAt time.Time
}

// normalizeEmail applies the repository email convention: trim surrounding
// whitespace and lowercase the address. The users table also enforces
// case-insensitive uniqueness on lower(email).
func normalizeEmail(email string) string {
	return strings.ToLower(strings.TrimSpace(email))
}
