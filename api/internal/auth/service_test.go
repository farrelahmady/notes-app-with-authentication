package auth

import (
	"context"
	"errors"
	"strings"
	"testing"

	"peo.local/app/internal/apierror"
	"peo.local/app/internal/auth/password"
	"peo.local/app/internal/store"
)

type fakeUserRepository struct {
	calls     int
	email     string
	hash      string
	createErr error
}

func (f *fakeUserRepository) CreateUser(ctx context.Context, email, passwordHash string) (store.User, error) {
	f.calls++
	f.email = email
	f.hash = passwordHash
	if f.createErr != nil {
		return store.User{}, f.createErr
	}
	return store.User{
		ID:           42,
		Email:        email,
		PasswordHash: passwordHash,
	}, nil
}

func TestServiceRegisterHashesPasswordAndNormalizesEmail(t *testing.T) {
	repo := &fakeUserRepository{}
	service := NewService(repo)

	rawPassword := strings.Repeat("p", 14)
	result, apiErr := service.Register(context.Background(), "  User.Name+Tag@Example.COM \t", rawPassword)
	if apiErr != nil {
		t.Fatalf("Register() error = %v, want nil", apiErr)
	}
	if result.ID != "42" || result.Email != "user.name+tag@example.com" {
		t.Fatalf("Register() = %+v, want id=42 email=user.name+tag@example.com", result)
	}
	if repo.calls != 1 {
		t.Fatalf("repository calls = %d, want 1", repo.calls)
	}
	if repo.email != "user.name+tag@example.com" {
		t.Fatalf("repository email = %q, want normalized", repo.email)
	}
	if !strings.HasPrefix(repo.hash, "$argon2id$v=19$m=19456,t=2,p=1$") {
		t.Fatalf("repository hash = %q, want Argon2id PHC prefix", repo.hash)
	}
	if strings.Contains(repo.hash, rawPassword) {
		t.Fatal("repository hash contains the raw password")
	}
	ok, err := password.Verify(rawPassword, repo.hash)
	if err != nil || !ok {
		t.Fatalf("Verify(stored hash) = (%v, %v), want (true, nil)", ok, err)
	}
}

func TestServiceRegisterRejectsInvalidCredentialsBeforeRepository(t *testing.T) {
	cases := []struct {
		name     string
		email    string
		password string
	}{
		{name: "empty email and password", email: "", password: ""},
		{name: "invalid email", email: "not-an-email", password: strings.Repeat("p", 14)},
		{name: "seven char password", email: "user@example.com", password: strings.Repeat("1", 7)},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			repo := &fakeUserRepository{}
			service := NewService(repo)
			_, apiErr := service.Register(context.Background(), tc.email, tc.password)
			if apiErr == nil {
				t.Fatal("Register() = nil, want validation error")
			}
			if apiErr.Status != 400 || apiErr.Envelope.Error.Code != apierror.CodeValidationError {
				t.Fatalf("Register() error = %+v, want 400 VALIDATION_ERROR", apiErr)
			}
			if repo.calls != 0 {
				t.Fatalf("repository calls = %d, want 0", repo.calls)
			}
		})
	}
}

func TestServiceRegisterMapsDuplicateAndInternalErrors(t *testing.T) {
	repo := &fakeUserRepository{createErr: store.ErrEmailAlreadyExists}
	service := NewService(repo)
	_, apiErr := service.Register(context.Background(), "user@example.com", strings.Repeat("p", 14))
	if apiErr == nil || apiErr.Status != 409 || apiErr.Envelope.Error.Code != apierror.CodeEmailAlreadyExists {
		t.Fatalf("duplicate Register() error = %+v, want 409 EMAIL_ALREADY_EXISTS", apiErr)
	}
	if apiErr.Envelope.Error.Message != apierror.MessageEmailAlreadyExists {
		t.Fatalf("duplicate message = %q, want %q", apiErr.Envelope.Error.Message, apierror.MessageEmailAlreadyExists)
	}
	if len(apiErr.Envelope.Error.Details) != 0 {
		t.Fatalf("duplicate details = %#v, want none", apiErr.Envelope.Error.Details)
	}

	internalCause := errors.New("SQL SELECT credential FROM users; internal-detail")
	repo = &fakeUserRepository{createErr: internalCause}
	service = NewService(repo)
	rawPassword := strings.Repeat("p", 14)
	_, apiErr = service.Register(context.Background(), "user@example.com", rawPassword)
	if apiErr == nil || apiErr.Status != 500 || apiErr.Envelope.Error.Code != apierror.CodeInternalError {
		t.Fatalf("internal Register() error = %+v, want 500 INTERNAL_ERROR", apiErr)
	}
	if apiErr.Envelope.Error.Message != apierror.MessageInternalError {
		t.Fatalf("internal message = %q, want generic", apiErr.Envelope.Error.Message)
	}
	if strings.Contains(apiErr.Error(), rawPassword) || strings.Contains(apiErr.Envelope.Error.Message, "SQL") {
		t.Fatalf("internal error leaks details: %v", apiErr)
	}
}
