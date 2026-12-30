package auth

import (
	"context"
	"crypto/sha256"
	"time"

	"peo.local/app/internal/store"
)

// ActiveSessionRepository looks up an unexpired session using only the
// SHA-256 digest of its opaque token. PostgreSQL implementations distinguish
// a missing session (store.ErrSessionNotFound) from a database failure.
type ActiveSessionRepository interface {
	FindActiveByTokenHash(ctx context.Context, tokenHash [sha256.Size]byte, now time.Time) (store.Session, error)
}

// SessionRevoker revokes a single session scoped to its owning user by
// recording revoked_at so logout never affects other sessions of the same user
// or sessions of other users.
type SessionRevoker interface {
	RevokeByIDForUser(ctx context.Context, sessionID, userID int64) error
}
