package auth

import (
	"context"
	"errors"
	"strconv"

	"peo.local/app/internal/auth/password"
	"peo.local/app/internal/httpapi"
	"peo.local/app/internal/store"
)

// UserRepository is the persistence boundary used by the auth service.
type UserRepository interface {
	CreateUser(ctx context.Context, email, passwordHash string) (store.User, error)
}

// RegisterResult is the public registration result. It intentionally excludes
// passwords, password hashes, tokens, and session data.
type RegisterResult struct {
	ID    string
	Email string
}

// Service orchestrates credential validation, Argon2id hashing, and user
// persistence for authentication endpoints.
type Service struct {
	users UserRepository
}

// NewService returns an auth Service backed by users.
func NewService(users UserRepository) *Service {
	return &Service{users: users}
}

// Register validates and normalizes credentials, hashes the password with
// Argon2id, and creates the user. It never creates a session or returns
// credentials. Duplicate emails are mapped to the canonical 409 error and any
// unexpected failure to the generic 500 error.
func (s *Service) Register(ctx context.Context, email, rawPassword string) (RegisterResult, *httpapi.APIError) {
	normalizedEmail, validationErr := ValidateCredentials(email, rawPassword)
	if validationErr != nil {
		return RegisterResult{}, validationErr
	}
	if s == nil || s.users == nil {
		return RegisterResult{}, httpapi.Internal(errors.New("auth user repository is not configured"))
	}

	passwordHash, err := password.Hash(rawPassword)
	if err != nil {
		return RegisterResult{}, httpapi.Internal(err)
	}

	user, err := s.users.CreateUser(ctx, normalizedEmail, passwordHash)
	if err != nil {
		if errors.Is(err, store.ErrEmailAlreadyExists) {
			return RegisterResult{}, httpapi.EmailConflict()
		}
		return RegisterResult{}, httpapi.Internal(err)
	}

	resultEmail := user.Email
	if resultEmail == "" {
		resultEmail = normalizedEmail
	}
	return RegisterResult{
		ID:    strconv.FormatInt(user.ID, 10),
		Email: resultEmail,
	}, nil
}
