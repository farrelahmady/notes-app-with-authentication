package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"time"
)

const insertSessionSQL = `
	INSERT INTO sessions (user_id, token_hash, expires_at)
	VALUES ($1, $2, $3)
	RETURNING id, user_id, token_hash, expires_at, created_at`

const selectActiveSessionByTokenHashSQL = `
	SELECT s.id, s.user_id
	FROM sessions s
	JOIN users u ON u.id = s.user_id
	WHERE s.token_hash = $1
		AND s.revoked_at IS NULL
		AND s.expires_at > $2`

const revokeSessionByIDForUserSQL = `
	UPDATE sessions
	SET revoked_at = now()
	WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`

// CreateSession stores a session for userID with the supplied 32-byte SHA-256
// token digest and expiry time. The digest is persisted as lowercase hex in
// the TEXT token_hash column; callers must pass the digest, never the raw
// token. It returns ErrTokenHashAlreadyExists on a duplicate digest,
// ErrUserNotFound when userID does not exist, and ErrInternal for any other
// database failure.
func (s *Store) CreateSession(
	ctx context.Context,
	userID int64,
	tokenHash [sha256.Size]byte,
	expiresAt time.Time,
) (Session, error) {
	storedTokenHash := hex.EncodeToString(tokenHash[:])

	var session Session
	err := s.db.QueryRowContext(ctx, insertSessionSQL, userID, storedTokenHash, expiresAt.UTC()).Scan(
		&session.ID,
		&session.UserID,
		&session.TokenHash,
		&session.ExpiresAt,
		&session.CreatedAt,
	)
	if err != nil {
		switch {
		case isConstraintViolation(err, pgUniqueViolation, sessionsTokenHashUniqueConstraint):
			return Session{}, ErrTokenHashAlreadyExists
		case isConstraintViolation(err, pgForeignKeyViolation, sessionsUserIDForeignKey):
			return Session{}, ErrUserNotFound
		default:
			return Session{}, ErrInternal
		}
	}

	session.ExpiresAt = session.ExpiresAt.UTC()
	session.CreatedAt = session.CreatedAt.UTC()
	return session, nil
}

// FindActiveByTokenHash returns the session whose SHA-256 token digest matches
// tokenHash, whose revoked_at is NULL, and whose expires_at is strictly after
// now (UTC). It returns ErrSessionNotFound when no active session matches so
// unknown, revoked, and expired sessions are indistinguishable, and ErrInternal
// for any database failure.
func (s *Store) FindActiveByTokenHash(
	ctx context.Context,
	tokenHash [sha256.Size]byte,
	now time.Time,
) (Session, error) {
	storedTokenHash := hex.EncodeToString(tokenHash[:])

	var session Session
	err := s.db.QueryRowContext(
		ctx,
		selectActiveSessionByTokenHashSQL,
		storedTokenHash,
		now.UTC(),
	).Scan(&session.ID, &session.UserID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Session{}, ErrSessionNotFound
		}
		return Session{}, ErrInternal
	}
	return session, nil
}

// RevokeByIDForUser marks exactly one session identified by sessionID and
// owned by userID as revoked by setting revoked_at once. Revoking an already
// revoked or missing row is treated as an idempotent success so logout can
// tolerate a concurrent revocation race. Any database failure returns
// ErrInternal.
func (s *Store) RevokeByIDForUser(ctx context.Context, sessionID, userID int64) error {
	if _, err := s.db.ExecContext(ctx, revokeSessionByIDForUserSQL, sessionID, userID); err != nil {
		return ErrInternal
	}
	return nil
}
