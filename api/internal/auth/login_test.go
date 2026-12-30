package auth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"peo.local/app/internal/apierror"
	"peo.local/app/internal/auth/password"
	"peo.local/app/internal/auth/session"
	"peo.local/app/internal/config"
	"peo.local/app/internal/httpapi"
	"peo.local/app/internal/store"
)

type fakeLoginRepository struct {
	user          store.User
	getErr        error
	createErr     error
	lookupCalls   int
	lookupEmail   string
	sessionCalls  int
	sessionUserID int64
	sessionHash   [sha256.Size]byte
	sessionExpiry time.Time
}

func (f *fakeLoginRepository) CreateUser(_ context.Context, email, passwordHash string) (store.User, error) {
	return store.User{ID: 42, Email: email, PasswordHash: passwordHash}, nil
}

func (f *fakeLoginRepository) GetUserByEmail(_ context.Context, email string) (store.User, error) {
	f.lookupCalls++
	f.lookupEmail = email
	if f.getErr != nil {
		return store.User{}, f.getErr
	}
	return f.user, nil
}

func (f *fakeLoginRepository) CreateSession(_ context.Context, userID int64, tokenHash [sha256.Size]byte, expiresAt time.Time) (store.Session, error) {
	f.sessionCalls++
	f.sessionUserID = userID
	f.sessionHash = tokenHash
	f.sessionExpiry = expiresAt
	if f.createErr != nil {
		return store.Session{}, f.createErr
	}
	return store.Session{ID: 1, UserID: userID, ExpiresAt: expiresAt}, nil
}

func mustTestPasswordHash(t *testing.T, raw string) string {
	t.Helper()
	hash, err := password.Hash(raw)
	if err != nil {
		t.Fatalf("password.Hash: %v", err)
	}
	return hash
}

func newLoginTestHandler(repo *fakeLoginRepository, cfg config.SessionConfig) http.Handler {
	handler := NewHandler(NewService(repo, WithSessionConfig(cfg)))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r = r.WithContext(httpapi.WithRequestID(r.Context(), handlerTestRequestID))
		handler.Login(w, r)
	})
}

func TestServiceLoginSuccessCreatesSessionWithHashedToken(t *testing.T) {
	const plainPassword = "CorrectHorsePassword1"
	repo := &fakeLoginRepository{user: store.User{
		ID:           42,
		Email:        "user@example.com",
		PasswordHash: mustTestPasswordHash(t, plainPassword),
	}}
	ttl := 2 * time.Hour
	service := NewService(repo, WithSessionConfig(config.SessionConfig{TTL: ttl, CookieSecure: false}))

	before := time.Now().UTC()
	result, apiErr := service.Login(context.Background(), "  User@Example.COM \t", plainPassword)
	after := time.Now().UTC()

	if apiErr != nil {
		t.Fatalf("Login() error = %v, want nil", apiErr)
	}
	if repo.lookupCalls != 1 || repo.lookupEmail != "user@example.com" {
		t.Fatalf("lookup = calls:%d email:%q, want normalized email", repo.lookupCalls, repo.lookupEmail)
	}
	if result.ID != "42" || result.Email != "user@example.com" {
		t.Fatalf("Login() = %+v, want id=42 normalized email", result)
	}
	if result.Token == "" || strings.Contains(result.Token, plainPassword) {
		t.Fatalf("Login() token invalid: %q", result.Token)
	}
	rawToken, err := base64.RawURLEncoding.DecodeString(result.Token)
	if err != nil {
		t.Fatalf("token is not base64url: %v", err)
	}
	if len(rawToken) != session.TokenBytes {
		t.Fatalf("decoded token bytes = %d, want %d", len(rawToken), session.TokenBytes)
	}
	if repo.sessionCalls != 1 || repo.sessionUserID != 42 {
		t.Fatalf("session calls = %d user=%d, want 1/42", repo.sessionCalls, repo.sessionUserID)
	}
	expectedHash := session.HashToken(result.Token)
	if repo.sessionHash != expectedHash {
		t.Fatal("repository received a token hash other than SHA-256 of the issued token")
	}
	expectedHex := hex.EncodeToString(expectedHash[:])
	if strings.Contains(expectedHex, result.Token) {
		t.Fatal("issued token unexpectedly contained in digest")
	}
	if result.ExpiresAt.Before(before.Add(ttl)) || result.ExpiresAt.After(after.Add(ttl)) {
		t.Fatalf("expires_at = %v, want between %v and %v", result.ExpiresAt, before.Add(ttl), after.Add(ttl))
	}
	if !repo.sessionExpiry.Equal(result.ExpiresAt) {
		t.Fatalf("persisted expiry = %v, want %v", repo.sessionExpiry, result.ExpiresAt)
	}
}

func TestServiceLoginUnknownEmailAndWrongPasswordAreIdentical(t *testing.T) {
	const plainPassword = "CorrectHorsePassword1"
	repo := &fakeLoginRepository{user: store.User{
		ID:           42,
		Email:        "user@example.com",
		PasswordHash: mustTestPasswordHash(t, plainPassword),
	}}
	service := NewService(repo, WithSessionConfig(config.SessionConfig{TTL: time.Hour}))

	_, wrongErr := service.Login(context.Background(), "user@example.com", "wrong-password")
	if wrongErr == nil {
		t.Fatal("wrong password Login() = nil, want 401")
	}
	if wrongErr.Status != http.StatusUnauthorized || wrongErr.Envelope.Error.Code != apierror.CodeInvalidCredentials {
		t.Fatalf("wrong password error = %+v, want 401 INVALID_CREDENTIALS", wrongErr)
	}
	if wrongErr.Envelope.Error.Message != apierror.MessageInvalidCredentials || len(wrongErr.Envelope.Error.Details) != 0 {
		t.Fatalf("wrong password error shape = %+v, want generic message and no details", wrongErr)
	}
	if repo.sessionCalls != 0 {
		t.Fatalf("sessions created on wrong password = %d, want 0", repo.sessionCalls)
	}

	repo.getErr = store.ErrUserNotFound
	_, unknownErr := service.Login(context.Background(), "missing@example.com", plainPassword)
	if unknownErr == nil {
		t.Fatal("unknown email Login() = nil, want 401")
	}
	if unknownErr.Status != wrongErr.Status ||
		unknownErr.Envelope.Error.Code != wrongErr.Envelope.Error.Code ||
		unknownErr.Envelope.Error.Message != wrongErr.Envelope.Error.Message {
		t.Fatalf("unknown email error = %+v, want identical to %+v", unknownErr, wrongErr)
	}
	if len(unknownErr.Envelope.Error.Details) != 0 {
		t.Fatalf("unknown email details = %#v, want none", unknownErr.Envelope.Error.Details)
	}
	if repo.sessionCalls != 0 {
		t.Fatalf("sessions created on unknown email = %d, want 0", repo.sessionCalls)
	}
}

func TestServiceLoginValidationAndPersistenceErrors(t *testing.T) {
	repo := &fakeLoginRepository{}
	service := NewService(repo, WithSessionConfig(config.SessionConfig{TTL: time.Hour}))

	_, validationErr := service.Login(context.Background(), "bad", "short")
	if validationErr == nil || validationErr.Status != http.StatusBadRequest || validationErr.Envelope.Error.Code != apierror.CodeValidationError {
		t.Fatalf("validation error = %+v, want 400 VALIDATION_ERROR", validationErr)
	}
	if repo.lookupCalls != 0 || repo.sessionCalls != 0 {
		t.Fatalf("repository touched on validation failure: lookup=%d sessions=%d", repo.lookupCalls, repo.sessionCalls)
	}

	repo.user = store.User{
		ID:           7,
		Email:        "user@example.com",
		PasswordHash: mustTestPasswordHash(t, "CorrectHorsePassword1"),
	}
	repo.createErr = errors.New("insert session failed")
	_, internalErr := service.Login(context.Background(), "user@example.com", "CorrectHorsePassword1")
	if internalErr == nil || internalErr.Status != http.StatusInternalServerError || internalErr.Envelope.Error.Code != apierror.CodeInternalError {
		t.Fatalf("session error = %+v, want 500 INTERNAL_ERROR", internalErr)
	}
	if internalErr.Envelope.Error.Message != apierror.MessageInternalError {
		t.Fatalf("session error message = %q, want generic", internalErr.Envelope.Error.Message)
	}
	if repo.sessionCalls != 1 {
		t.Fatalf("session attempts = %d, want 1", repo.sessionCalls)
	}
}

func TestHandlerLoginSetsCookieOnlyOnSuccess(t *testing.T) {
	const plainPassword = "CorrectHorsePassword1"
	hash := mustTestPasswordHash(t, plainPassword)

	for _, secure := range []bool{false, true} {
		name := "insecure"
		if secure {
			name = "secure"
		}
		t.Run(name, func(t *testing.T) {
			repo := &fakeLoginRepository{user: store.User{
				ID:           42,
				Email:        "user@example.com",
				PasswordHash: hash,
			}}
			ttl := 90*time.Minute + 500*time.Millisecond
			handler := newLoginTestHandler(repo, config.SessionConfig{TTL: ttl, CookieSecure: secure})
			before := time.Now().UTC()
			req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login",
				strings.NewReader(`{"email":" User@Example.COM ","password":"`+plainPassword+`"}`))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()

			handler.ServeHTTP(rec, req)
			after := time.Now().UTC()

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
			}
			if got := rec.Header().Get("Cache-Control"); got != "no-store" {
				t.Fatalf("Cache-Control = %q, want no-store", got)
			}
			if got := rec.Header().Get(httpapi.RequestIDHeader); got != handlerTestRequestID {
				t.Fatalf("X-Request-ID = %q, want %q", got, handlerTestRequestID)
			}
			body := rec.Body.String()
			var payload struct {
				Data map[string]any `json:"data"`
				Meta struct {
					RequestID string `json:"requestId"`
				} `json:"meta"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
				t.Fatalf("decode response: %v; body=%s", err, body)
			}
			if len(payload.Data) != 2 || payload.Data["id"] != "42" || payload.Data["email"] != "user@example.com" {
				t.Fatalf("data = %#v, want only id and normalized email", payload.Data)
			}
			if payload.Meta.RequestID != handlerTestRequestID {
				t.Fatalf("meta.requestId = %q, want %q", payload.Meta.RequestID, handlerTestRequestID)
			}

			cookies := rec.Result().Cookies()
			if len(cookies) != 1 {
				t.Fatalf("cookies = %d, want exactly 1 Set-Cookie", len(cookies))
			}
			cookie := cookies[0]
			if cookie.Name != SessionCookieName || cookie.Value == "" {
				t.Fatalf("cookie = %+v, want session token", cookie)
			}
			if strings.Contains(body, cookie.Value) || strings.Contains(body, plainPassword) || strings.Contains(body, "$argon2id$") {
				t.Fatalf("response body leaks credential material: %s", body)
			}
			if cookie.Path != "/" || !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode {
				t.Fatalf("cookie attributes = path:%q httpOnly:%v sameSite:%v", cookie.Path, cookie.HttpOnly, cookie.SameSite)
			}
			if cookie.Secure != secure {
				t.Fatalf("cookie.Secure = %v, want %v", cookie.Secure, secure)
			}
			if cookie.Domain != "" {
				t.Fatalf("cookie.Domain = %q, want empty", cookie.Domain)
			}
			if cookie.MaxAge != 5400 {
				t.Fatalf("cookie.MaxAge = %d, want floor(TTL seconds)=5400", cookie.MaxAge)
			}
			if time.Duration(cookie.MaxAge)*time.Second > ttl {
				t.Fatalf("cookie.MaxAge %ds exceeds TTL %v", cookie.MaxAge, ttl)
			}
			if cookie.Expires.IsZero() || cookie.Expires.After(after.Add(ttl)) {
				t.Fatalf("cookie.Expires = %v, want non-zero and not after %v", cookie.Expires, after.Add(ttl))
			}
			if cookie.Expires.Before(before) {
				t.Fatalf("cookie.Expires = %v, want after request start %v", cookie.Expires, before)
			}

			rawSetCookie := rec.Header().Get("Set-Cookie")
			if !strings.Contains(rawSetCookie, "SameSite=Lax") || !strings.Contains(rawSetCookie, "Path=/") ||
				!strings.Contains(rawSetCookie, "HttpOnly") || strings.Contains(rawSetCookie, "Domain=") {
				t.Fatalf("Set-Cookie attributes invalid: %s", rawSetCookie)
			}
		})
	}
}

func TestHandlerLoginFailuresNeverSetCookie(t *testing.T) {
	const plainPassword = "CorrectHorsePassword1"
	hash := mustTestPasswordHash(t, plainPassword)

	cases := []struct {
		name       string
		repo       *fakeLoginRepository
		body       string
		wantStatus int
		wantCode   string
		wantDetail bool
	}{
		{
			name: "wrong password",
			repo: &fakeLoginRepository{user: store.User{
				ID: 42, Email: "user@example.com", PasswordHash: hash,
			}},
			body:       `{"email":"user@example.com","password":"WrongPassword1"}`,
			wantStatus: http.StatusUnauthorized,
			wantCode:   apierror.CodeInvalidCredentials,
		},
		{
			name:       "unknown email",
			repo:       &fakeLoginRepository{getErr: store.ErrUserNotFound},
			body:       `{"email":"missing@example.com","password":"` + plainPassword + `"}`,
			wantStatus: http.StatusUnauthorized,
			wantCode:   apierror.CodeInvalidCredentials,
		},
		{
			name:       "validation",
			repo:       &fakeLoginRepository{},
			body:       `{"email":"bad","password":"short"}`,
			wantStatus: http.StatusBadRequest,
			wantCode:   apierror.CodeValidationError,
			wantDetail: true,
		},
		{
			name: "session insert failure",
			repo: &fakeLoginRepository{
				user: store.User{
					ID: 42, Email: "user@example.com", PasswordHash: hash,
				},
				createErr: errors.New("SELECT secret FROM sessions"),
			},
			body:       `{"email":"user@example.com","password":"` + plainPassword + `"}`,
			wantStatus: http.StatusInternalServerError,
			wantCode:   apierror.CodeInternalError,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			handler := newLoginTestHandler(tc.repo, config.SessionConfig{TTL: time.Hour})
			req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", strings.NewReader(tc.body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()

			handler.ServeHTTP(rec, req)

			if rec.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d; body=%s", rec.Code, tc.wantStatus, rec.Body.String())
			}
			if got := rec.Header().Get("Cache-Control"); got != "no-store" {
				t.Fatalf("Cache-Control = %q, want no-store", got)
			}
			if got := rec.Header().Values("Set-Cookie"); len(got) != 0 {
				t.Fatalf("Set-Cookie = %v, want none", got)
			}
			var envelope struct {
				Error map[string]any `json:"error"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &envelope); err != nil {
				t.Fatalf("decode error envelope: %v; body=%s", err, rec.Body.String())
			}
			if envelope.Error["code"] != tc.wantCode {
				t.Fatalf("error.code = %v, want %q", envelope.Error["code"], tc.wantCode)
			}
			_, hasDetails := envelope.Error["details"]
			if hasDetails != tc.wantDetail {
				t.Fatalf("details present = %v, want %v", hasDetails, tc.wantDetail)
			}
			body := rec.Body.String()
			for _, leaked := range []string{plainPassword, "WrongPassword1", "$argon2id$", "SELECT", "secret FROM"} {
				if strings.Contains(body, leaked) {
					t.Fatalf("error body leaked %q: %s", leaked, body)
				}
			}
		})
	}
}
