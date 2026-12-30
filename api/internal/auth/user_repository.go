package auth

import (
	"context"

	"peo.local/app/internal/store"
)

// PublicUserFinder looks up only the public projection of a user (id and
// email). Implementations must never select password hashes or other internal
// fields for this response path.
type PublicUserFinder interface {
	GetPublicUserByID(ctx context.Context, userID int64) (store.User, error)
}
