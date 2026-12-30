package store

import (
	"errors"

	"github.com/lib/pq"
)

// Domain errors returned by Store. Unexpected PostgreSQL errors are mapped to
// ErrInternal without wrapping driver messages, so SQL text, constraint names,
// and other internal details never leak to callers or responses.
var (
	// ErrEmailAlreadyExists is returned when the users email unique index
	// rejects a create for an email that already exists (case-insensitively).
	ErrEmailAlreadyExists = errors.New("email already exists")

	// ErrTokenHashAlreadyExists is returned when the sessions token_hash unique
	// index rejects a duplicate session token digest.
	ErrTokenHashAlreadyExists = errors.New("session token hash already exists")

	// ErrUserNotFound is returned when a user lookup finds no row or a session
	// references a user that does not exist.
	ErrUserNotFound = errors.New("user not found")

	// ErrSessionNotFound is returned when no active (unexpired) session matches
	// a token digest. It intentionally does not distinguish unknown, revoked,
	// and expired sessions.
	ErrSessionNotFound = errors.New("session not found")

	// ErrInternal is returned for any unexpected database failure. Its message
	// intentionally carries no SQL or driver detail.
	ErrInternal = errors.New("database operation failed")
)

const (
	pgUniqueViolation     = "23505"
	pgForeignKeyViolation = "23503"

	usersEmailUniqueConstraint        = "users_email_lower_uidx"
	sessionsTokenHashUniqueConstraint = "sessions_token_hash_uidx"
	sessionsUserIDForeignKey          = "sessions_user_id_fkey"
)

// isConstraintViolation reports whether err is a PostgreSQL error with the
// given SQLSTATE code and constraint/index name.
func isConstraintViolation(err error, code, constraint string) bool {
	var pqErr *pq.Error
	if !errors.As(err, &pqErr) {
		return false
	}
	return string(pqErr.Code) == code && pqErr.Constraint == constraint
}
