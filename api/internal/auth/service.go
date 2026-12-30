package auth

import (
	"context"
	"crypto/sha256"
	"errors"
	"strconv"
	"sync"
	"time"

	"peo.local/app/internal/apierror"
	"peo.local/app/internal/auth/password"
	"peo.local/app/internal/auth/session"
	"peo.local/app/internal/config"
	"peo.local/app/internal/store"
)

// UserRepository is the persistence boundary used by auth handlers for user
// creation.
type UserRepository interface {
	CreateUser(ctx context.Context, email, passwordHash string) (store.User, error)
}

// UserFinder looks up users by normalized email. PostgreSQL repositories
// satisfy this interface alongside UserRepository.
type UserFinder interface {
	GetUserByEmail(ctx context.Context, email string) (store.User, error)
}

// SessionRepository persists server-side sessions. It accepts only the SHA-256
// digest of an opaque session token, never the raw token.
type SessionRepository interface {
	CreateSession(ctx context.Context, userID int64, tokenHash [sha256.Size]byte, expiresAt time.Time) (store.Session, error)
}

// RegisterResult is the public registration result. It intentionally excludes
// passwords, password hashes, tokens, and session data.
type RegisterResult struct {
	ID    string
	Email string
}

// LoginResult is the successful login result. Token is only used to set the
// session cookie and must never be returned in a response body or logged.
type LoginResult struct {
	ID        string
	Email     string
	Token     string
	ExpiresAt time.Time
}

// ServiceOption customizes an auth Service.
type ServiceOption func(*Service)

// WithSessionConfig sets the session TTL and cookie security configuration.
func WithSessionConfig(cfg config.SessionConfig) ServiceOption {
	return func(s *Service) {
		s.sessionConfig = cfg
	}
}

// WithSessionRepository overrides the session repository detected from the
// user repository.
func WithSessionRepository(repo SessionRepository) ServiceOption {
	return func(s *Service) {
		s.sessions = repo
	}
}

// WithUserFinder overrides the user lookup repository detected from the user
// repository.
func WithUserFinder(finder UserFinder) ServiceOption {
	return func(s *Service) {
		s.finder = finder
	}
}

// WithPublicUserFinder overrides the public user projection repository
// detected from the user repository.
func WithPublicUserFinder(finder PublicUserFinder) ServiceOption {
	return func(s *Service) {
		s.publicUsers = finder
	}
}

// WithSessionRevoker overrides the session revocation repository detected from
// the user repository.
func WithSessionRevoker(revoker SessionRevoker) ServiceOption {
	return func(s *Service) {
		s.sessionRevoker = revoker
	}
}

var (
	dummyHashOnce sync.Once
	dummyHash     string
	dummyHashErr  error
)

// dummyPasswordHash returns one valid Argon2id hash for the lifetime of the
// process. Login verifies against it when the email is unknown so the cost of
// missing-user and wrong-password attempts stays comparable.
func dummyPasswordHash() (string, error) {
	dummyHashOnce.Do(func() {
		dummyHash, dummyHashErr = password.Hash("dummy-password-for-timing-only")
	})
	return dummyHash, dummyHashErr
}

// Service orchestrates credential validation, Argon2id hashing/verification,
// and user/session persistence for authentication endpoints.
type Service struct {
	users          UserRepository
	finder         UserFinder
	publicUsers    PublicUserFinder
	sessions       SessionRepository
	sessionRevoker SessionRevoker
	sessionConfig  config.SessionConfig
	dummyHash      string
	dummyHashErr   error
}

// NewService returns an auth Service backed by users. When users also
// implements UserFinder and SessionRepository (as *store.Store does), login
// support is wired automatically.
func NewService(users UserRepository, options ...ServiceOption) *Service {
	hash, hashErr := dummyPasswordHash()
	service := &Service{
		users: users,
		sessionConfig: config.SessionConfig{
			TTL:          config.DefaultSessionTTL,
			CookieSecure: config.DefaultCookieSecure,
		},
		dummyHash:    hash,
		dummyHashErr: hashErr,
	}
	if finder, ok := users.(UserFinder); ok {
		service.finder = finder
	}
	if sessions, ok := users.(SessionRepository); ok {
		service.sessions = sessions
	}
	if publicUsers, ok := users.(PublicUserFinder); ok {
		service.publicUsers = publicUsers
	}
	if sessionRevoker, ok := users.(SessionRevoker); ok {
		service.sessionRevoker = sessionRevoker
	}
	for _, option := range options {
		if option != nil {
			option(service)
		}
	}
	if service.sessionConfig.TTL <= 0 {
		service.sessionConfig.TTL = config.DefaultSessionTTL
	}
	return service
}

// SessionConfig returns the validated session configuration used by the
// service for login cookies and expiry computation.
func (s *Service) SessionConfig() config.SessionConfig {
	if s == nil {
		return config.SessionConfig{
			TTL:          config.DefaultSessionTTL,
			CookieSecure: config.DefaultCookieSecure,
		}
	}
	return s.sessionConfig
}

// Register validates and normalizes credentials, hashes the password with
// Argon2id, and creates the user. It never creates a session or returns
// credentials. Duplicate emails are mapped to the canonical 409 error and any
// unexpected failure to the generic 500 error.
func (s *Service) Register(ctx context.Context, email, rawPassword string) (RegisterResult, *apierror.APIError) {
	normalizedEmail, validationErr := ValidateCredentials(email, rawPassword)
	if validationErr != nil {
		return RegisterResult{}, validationErr
	}
	if s == nil || s.users == nil {
		return RegisterResult{}, apierror.InternalError(errors.New("auth user repository is not configured"))
	}

	passwordHash, err := password.Hash(rawPassword)
	if err != nil {
		return RegisterResult{}, apierror.InternalError(err)
	}

	user, err := s.users.CreateUser(ctx, normalizedEmail, passwordHash)
	if err != nil {
		if errors.Is(err, store.ErrEmailAlreadyExists) {
			return RegisterResult{}, apierror.EmailAlreadyExistsError()
		}
		return RegisterResult{}, apierror.InternalError(err)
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

// Login validates and normalizes credentials, verifies the Argon2id password
// hash, creates an opaque server-side session, and returns the public user data
// plus the raw cookie token for the handler to set. Unknown emails and wrong
// passwords return the same generic 401 INVALID_CREDENTIALS without creating a
// session. Unexpected persistence failures become a generic 500.
func (s *Service) Login(ctx context.Context, email, rawPassword string) (LoginResult, *apierror.APIError) {
	normalizedEmail, validationErr := ValidateCredentials(email, rawPassword)
	if validationErr != nil {
		return LoginResult{}, validationErr
	}
	if s == nil || s.finder == nil || s.sessions == nil {
		return LoginResult{}, apierror.InternalError(errors.New("auth login dependencies are not configured"))
	}

	user, err := s.finder.GetUserByEmail(ctx, normalizedEmail)
	if err != nil {
		if errors.Is(err, store.ErrUserNotFound) {
			if dummyErr := s.verifyDummyPassword(rawPassword); dummyErr != nil {
				return LoginResult{}, apierror.InternalError(dummyErr)
			}
			return LoginResult{}, apierror.InvalidCredentialsError()
		}
		return LoginResult{}, apierror.InternalError(err)
	}

	matched, verifyErr := password.Verify(rawPassword, user.PasswordHash)
	if verifyErr != nil {
		return LoginResult{}, apierror.InternalError(verifyErr)
	}
	if !matched {
		return LoginResult{}, apierror.InvalidCredentialsError()
	}

	token, err := session.GenerateToken()
	if err != nil {
		return LoginResult{}, apierror.InternalError(err)
	}
	tokenHash := session.HashToken(token)
	expiresAt := session.ExpiresAt(time.Now().UTC(), s.sessionConfig.TTL)
	if _, err := s.sessions.CreateSession(ctx, user.ID, tokenHash, expiresAt); err != nil {
		return LoginResult{}, apierror.InternalError(err)
	}

	resultEmail := user.Email
	if resultEmail == "" {
		resultEmail = normalizedEmail
	}
	return LoginResult{
		ID:        strconv.FormatInt(user.ID, 10),
		Email:     resultEmail,
		Token:     token,
		ExpiresAt: expiresAt,
	}, nil
}

func (s *Service) verifyDummyPassword(rawPassword string) error {
	if s.dummyHashErr != nil {
		return s.dummyHashErr
	}
	_, err := password.Verify(rawPassword, s.dummyHash)
	return err
}

// SessionUser returns the public projection (id and email) for the
// authenticated user. A missing user record caused by data inconsistency maps
// to the same generic 401 as an invalid session; unexpected database failures
// map to a generic 500.
func (s *Service) SessionUser(ctx context.Context, userID int64) (UserPublic, *apierror.APIError) {
	if s == nil || s.publicUsers == nil {
		return UserPublic{}, apierror.InternalError(errors.New("auth public user repository is not configured"))
	}
	user, err := s.publicUsers.GetPublicUserByID(ctx, userID)
	if err != nil {
		if errors.Is(err, store.ErrUserNotFound) {
			return UserPublic{}, apierror.UnauthenticatedError()
		}
		return UserPublic{}, apierror.InternalError(err)
	}
	return UserPublic{
		ID:    strconv.FormatInt(user.ID, 10),
		Email: user.Email,
	}, nil
}

// Logout revokes only the current session identified by the authenticated
// principal by setting revoked_at. A concurrent revocation is idempotent; any
// database failure maps to a generic 500 so the caller never claims logout
// succeeded.
func (s *Service) Logout(ctx context.Context, sessionID, userID int64) *apierror.APIError {
	if s == nil || s.sessionRevoker == nil {
		return apierror.InternalError(errors.New("auth session revoker is not configured"))
	}
	if err := s.sessionRevoker.RevokeByIDForUser(ctx, sessionID, userID); err != nil {
		return apierror.InternalError(err)
	}
	return nil
}
