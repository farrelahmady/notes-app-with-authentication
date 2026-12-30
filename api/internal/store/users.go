package store

import (
	"context"
	"database/sql"
	"errors"
)

const (
	insertUserSQL = `
		INSERT INTO users (email, password_hash)
		VALUES ($1, $2)
		RETURNING id, email, password_hash, created_at, updated_at`

	selectUserByEmailSQL = `
		SELECT id, email, password_hash, created_at, updated_at
		FROM users
		WHERE lower(email) = $1`

	selectPublicUserByIDSQL = `
		SELECT id, email
		FROM users
		WHERE id = $1`
)

// CreateUser stores a new user with a normalized (trimmed, lowercase) email
// and the supplied password hash. It returns ErrEmailAlreadyExists when the
// case-insensitive unique email constraint is violated, ErrInternal for any
// other database failure.
func (s *Store) CreateUser(ctx context.Context, email, passwordHash string) (User, error) {
	normalizedEmail := normalizeEmail(email)

	var user User
	err := s.db.QueryRowContext(ctx, insertUserSQL, normalizedEmail, passwordHash).Scan(
		&user.ID,
		&user.Email,
		&user.PasswordHash,
		&user.CreatedAt,
		&user.UpdatedAt,
	)
	if err != nil {
		if isConstraintViolation(err, pgUniqueViolation, usersEmailUniqueConstraint) {
			return User{}, ErrEmailAlreadyExists
		}
		return User{}, ErrInternal
	}

	user.CreatedAt = user.CreatedAt.UTC()
	user.UpdatedAt = user.UpdatedAt.UTC()
	return user, nil
}

// GetPublicUserByID returns only the public user projection (id and email) for
// userID. Password hashes and audit columns are never selected. It returns
// ErrUserNotFound when no user matches and ErrInternal for any other database
// failure.
func (s *Store) GetPublicUserByID(ctx context.Context, userID int64) (User, error) {
	var user User
	err := s.db.QueryRowContext(ctx, selectPublicUserByIDSQL, userID).Scan(
		&user.ID,
		&user.Email,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return User{}, ErrUserNotFound
		}
		return User{}, ErrInternal
	}
	return user, nil
}

// GetUserByEmail returns the user with the given email. The email is
// normalized (trimmed, lowercase) before lookup and match is case-insensitive
// through lower(email). It returns ErrUserNotFound when no user matches and
// ErrInternal for any other database failure.
func (s *Store) GetUserByEmail(ctx context.Context, email string) (User, error) {
	normalizedEmail := normalizeEmail(email)

	var user User
	err := s.db.QueryRowContext(ctx, selectUserByEmailSQL, normalizedEmail).Scan(
		&user.ID,
		&user.Email,
		&user.PasswordHash,
		&user.CreatedAt,
		&user.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return User{}, ErrUserNotFound
		}
		return User{}, ErrInternal
	}

	user.CreatedAt = user.CreatedAt.UTC()
	user.UpdatedAt = user.UpdatedAt.UTC()
	return user, nil
}
