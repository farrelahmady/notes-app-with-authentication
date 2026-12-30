// Package password implements Argon2id password hashing and verification using
// the PHC string format.
package password

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"golang.org/x/crypto/argon2"
)

// Fixed Argon2id security parameters from the technical design. These are
// constants, not environment configuration.
const (
	Algorithm   = "argon2id"
	Version     = 19
	SaltLength  = 16
	Memory      = 19456
	Iterations  = 2
	Parallelism = 1
	KeyLength   = 32
)

// ErrInvalidHash is returned when a stored hash is not a valid Argon2id PHC
// string. It never contains the supplied hash or password.
var ErrInvalidHash = errors.New("invalid password hash")

// Verify checks password against encodedHash. It returns (true, nil) on a
// match, (false, nil) on a password mismatch, or (false, ErrInvalidHash) when
// the encoded hash cannot be parsed. Parameters are read from the encoded hash
// and comparison is constant-time.
func Verify(password, encodedHash string) (bool, error) {
	parsed, err := parse(encodedHash)
	if err != nil {
		return false, err
	}
	derived := argon2.IDKey(
		[]byte(password),
		parsed.salt,
		parsed.iterations,
		parsed.memory,
		parsed.parallelism,
		uint32(len(parsed.key)),
	)
	return subtle.ConstantTimeCompare(derived, parsed.key) == 1, nil
}

// Hash derives a PHC-encoded Argon2id hash for password using a fresh random
// 16-byte salt. The returned string has the form
// $argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>.
func Hash(password string) (string, error) {
	salt := make([]byte, SaltLength)
	if _, err := rand.Read(salt); err != nil {
		return "", fmt.Errorf("generate password salt: %w", err)
	}
	key := argon2.IDKey([]byte(password), salt, Iterations, Memory, Parallelism, KeyLength)
	return fmt.Sprintf(
		"$%s$v=%d$m=%d,t=%d,p=%d$%s$%s",
		Algorithm,
		Version,
		Memory,
		Iterations,
		Parallelism,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(key),
	), nil
}

type hashParams struct {
	memory      uint32
	iterations  uint32
	parallelism uint8
	salt        []byte
	key         []byte
}

func parse(encodedHash string) (hashParams, error) {
	parts := strings.Split(encodedHash, "$")
	if len(parts) != 6 || parts[0] != "" || parts[1] != Algorithm {
		return hashParams{}, ErrInvalidHash
	}

	versionPart := parts[2]
	if !strings.HasPrefix(versionPart, "v=") {
		return hashParams{}, ErrInvalidHash
	}
	version, err := strconv.ParseUint(strings.TrimPrefix(versionPart, "v="), 10, 32)
	if err != nil || version != Version {
		return hashParams{}, ErrInvalidHash
	}

	paramParts := strings.Split(parts[3], ",")
	if len(paramParts) != 3 {
		return hashParams{}, ErrInvalidHash
	}
	memory, ok := parseParam(paramParts[0], "m=", 32)
	if !ok || memory == 0 {
		return hashParams{}, ErrInvalidHash
	}
	iterations, ok := parseParam(paramParts[1], "t=", 32)
	if !ok || iterations == 0 {
		return hashParams{}, ErrInvalidHash
	}
	parallelism, ok := parseParam(paramParts[2], "p=", 8)
	if !ok || parallelism == 0 {
		return hashParams{}, ErrInvalidHash
	}

	if parts[4] == "" || parts[5] == "" {
		return hashParams{}, ErrInvalidHash
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil || len(salt) == 0 {
		return hashParams{}, ErrInvalidHash
	}
	key, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil || len(key) == 0 {
		return hashParams{}, ErrInvalidHash
	}

	return hashParams{
		memory:      uint32(memory),
		iterations:  uint32(iterations),
		parallelism: uint8(parallelism),
		salt:        salt,
		key:         key,
	}, nil
}

func parseParam(part, prefix string, bitSize int) (uint64, bool) {
	if !strings.HasPrefix(part, prefix) {
		return 0, false
	}
	value, err := strconv.ParseUint(strings.TrimPrefix(part, prefix), 10, bitSize)
	if err != nil {
		return 0, false
	}
	return value, true
}
