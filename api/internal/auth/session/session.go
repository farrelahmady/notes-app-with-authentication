// Package session provides opaque session token generation, token digesting,
// and expiry computation for server-side sessions.
package session

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"time"
)

// TokenBytes is the number of random bytes in an opaque session token (256
// bits of entropy).
const TokenBytes = 32

// GenerateToken returns a new opaque session token: 32 bytes from crypto/rand
// encoded as unpadded base64url. Every call returns a fresh token.
func GenerateToken() (string, error) {
	raw := make([]byte, TokenBytes)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("generate session token: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(raw), nil
}

// HashToken returns the 32-byte SHA-256 digest of an opaque session token. Only
// this digest may be persisted; the raw token never is.
func HashToken(token string) [sha256.Size]byte {
	return sha256.Sum256([]byte(token))
}

// ExpiresAt returns the UTC session expiry for a session created at now with
// the given TTL.
func ExpiresAt(now time.Time, ttl time.Duration) time.Time {
	return now.UTC().Add(ttl)
}
