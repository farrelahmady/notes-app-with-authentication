package tests

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"peo.local/app/internal/apierror"
	"peo.local/app/internal/app"
	"peo.local/app/internal/auth"
	"peo.local/app/internal/auth/session"
	"peo.local/app/internal/config"
	"peo.local/app/internal/httpapi"
	"peo.local/app/internal/store"
)

func performLoginRequest(router http.Handler, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func registerUserForLogin(t *testing.T, ctx context.Context, db *sql.DB, router http.Handler, rawEmail, password string) int64 {
	t.Helper()
	rec := performRegisterRequest(router, marshalRegisterBody(t, rawEmail, password))
	if rec.Code != http.StatusCreated {
		t.Fatalf("register status = %d, want 201; body=%s", rec.Code, rec.Body.String())
	}
	normalized := strings.ToLower(strings.TrimSpace(rawEmail))
	var userID int64
	if err := db.QueryRowContext(ctx, `SELECT id FROM users WHERE lower(email) = $1`, normalized).Scan(&userID); err != nil {
		t.Fatalf("query registered user: %v", err)
	}
	cleanupUserByID(t, db, userID)
	return userID
}

func assertLoginErrorEnvelope(t *testing.T, rec *httptest.ResponseRecorder, wantStatus int, wantCode string, wantDetails bool) map[string]any {
	t.Helper()
	if rec.Code != wantStatus {
		t.Fatalf("status = %d, want %d; body=%s", rec.Code, wantStatus, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	if got := rec.Header().Values("Set-Cookie"); len(got) != 0 {
		t.Fatalf("Set-Cookie = %v, want no cookie on error", got)
	}
	headerID := rec.Header().Get(httpapi.RequestIDHeader)
	if len(headerID) != 32 {
		t.Fatalf("X-Request-ID = %q, want 32 chars", headerID)
	}
	envelope := decodeRegisterJSON(t, rec.Body.Bytes())
	if len(envelope) != 1 {
		t.Fatalf("error envelope keys = %v, want only error", envelope)
	}
	errorObject, ok := envelope["error"].(map[string]any)
	if !ok {
		t.Fatalf("error envelope missing error object: %s", rec.Body.String())
	}
	if errorObject["code"] != wantCode {
		t.Fatalf("error.code = %v, want %q", errorObject["code"], wantCode)
	}
	if message, _ := errorObject["message"].(string); strings.TrimSpace(message) == "" {
		t.Fatalf("error.message = %v, want non-empty", errorObject["message"])
	}
	if errorObject["requestId"] != headerID {
		t.Fatalf("error.requestId = %v, want %q", errorObject["requestId"], headerID)
	}
	_, hasDetails := errorObject["details"]
	if hasDetails != wantDetails {
		t.Fatalf("details present = %v, want %v; body=%s", hasDetails, wantDetails, rec.Body.String())
	}
	return errorObject
}

func loginSessionCookie(t *testing.T, rec *httptest.ResponseRecorder) *http.Cookie {
	t.Helper()
	cookies := rec.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("cookies = %d, want exactly 1 session cookie; Set-Cookie=%v", len(cookies), rec.Header().Values("Set-Cookie"))
	}
	cookie := cookies[0]
	if cookie.Name != auth.SessionCookieName {
		t.Fatalf("cookie name = %q, want %q", cookie.Name, auth.SessionCookieName)
	}
	if cookie.Value == "" {
		t.Fatal("cookie value is empty")
	}
	return cookie
}

func TestLoginSuccessCookieSessionAndTokenHashIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	ttl := 2 * time.Hour
	router := app.NewRouterWithConfig(store.New(db), config.SessionConfig{TTL: ttl, CookieSecure: false})

	rawEmail := "  Login.Success+" + randomSuffix(t) + "@Example.COM \t"
	normalizedEmail := strings.ToLower(strings.TrimSpace(rawEmail))
	const plainPassword = "CorrectHorsePassword1"
	userID := registerUserForLogin(t, ctx, db, router, rawEmail, plainPassword)

	before := time.Now().UTC()
	rec := performLoginRequest(router, marshalRegisterBody(t, "  "+strings.ToUpper(normalizedEmail)+" ", plainPassword))
	after := time.Now().UTC()

	if rec.Code != http.StatusOK {
		t.Fatalf("login status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	headerID := rec.Header().Get(httpapi.RequestIDHeader)
	if len(headerID) != 32 {
		t.Fatalf("X-Request-ID = %q, want 32 chars", headerID)
	}

	cookie := loginSessionCookie(t, rec)
	bodyText := rec.Body.String()
	assertNoInternalLeak(t, bodyText, plainPassword, strings.TrimSpace(rawEmail))
	if strings.Contains(bodyText, cookie.Value) {
		t.Fatal("response body contains the raw session token")
	}

	envelope := decodeRegisterJSON(t, rec.Body.Bytes())
	if len(envelope) != 2 {
		t.Fatalf("success envelope keys = %v, want data and meta", envelope)
	}
	data, ok := envelope["data"].(map[string]any)
	if !ok || len(data) != 2 {
		t.Fatalf("data = %#v, want only id and email", envelope["data"])
	}
	if data["id"] != strconv.FormatInt(userID, 10) {
		t.Fatalf("data.id = %v, want %q", data["id"], strconv.FormatInt(userID, 10))
	}
	if data["email"] != normalizedEmail {
		t.Fatalf("data.email = %v, want %q", data["email"], normalizedEmail)
	}
	meta, ok := envelope["meta"].(map[string]any)
	if !ok || len(meta) != 1 || meta["requestId"] != headerID {
		t.Fatalf("meta = %#v, want requestId %q", envelope["meta"], headerID)
	}

	if cookie.Path != "/" || !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode || cookie.Secure {
		t.Fatalf("cookie attributes = path:%q httpOnly:%v sameSite:%v secure:%v", cookie.Path, cookie.HttpOnly, cookie.SameSite, cookie.Secure)
	}
	if cookie.Domain != "" {
		t.Fatalf("cookie.Domain = %q, want empty", cookie.Domain)
	}
	if cookie.MaxAge != int(ttl/time.Second) {
		t.Fatalf("cookie.MaxAge = %d, want %d", cookie.MaxAge, int(ttl/time.Second))
	}
	if time.Duration(cookie.MaxAge)*time.Second > ttl {
		t.Fatalf("cookie.MaxAge %ds exceeds TTL %v", cookie.MaxAge, ttl)
	}
	if cookie.Expires.IsZero() || cookie.Expires.After(after.Add(ttl)) {
		t.Fatalf("cookie.Expires = %v, want not after %v", cookie.Expires, after.Add(ttl))
	}

	rawTokenBytes, err := base64.RawURLEncoding.DecodeString(cookie.Value)
	if err != nil {
		t.Fatalf("cookie token is not base64url: %v", err)
	}
	if len(rawTokenBytes) != session.TokenBytes || len(rawTokenBytes)*8 != 256 {
		t.Fatalf("token entropy bytes = %d, want %d (256 bits)", len(rawTokenBytes), session.TokenBytes)
	}

	var sessionCount int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM sessions WHERE user_id = $1`, userID).Scan(&sessionCount); err != nil {
		t.Fatalf("count sessions: %v", err)
	}
	if sessionCount != 1 {
		t.Fatalf("sessions after login = %d, want exactly 1", sessionCount)
	}
	var storedUserID int64
	var storedTokenHash string
	var storedExpiresAt time.Time
	if err := db.QueryRowContext(ctx,
		`SELECT user_id, token_hash, expires_at FROM sessions WHERE user_id = $1`,
		userID,
	).Scan(&storedUserID, &storedTokenHash, &storedExpiresAt); err != nil {
		t.Fatalf("query session: %v", err)
	}
	if storedUserID != userID {
		t.Fatalf("session user_id = %d, want %d", storedUserID, userID)
	}
	digest := sha256.Sum256([]byte(cookie.Value))
	expectedTokenHash := hex.EncodeToString(digest[:])
	if storedTokenHash != expectedTokenHash || len(storedTokenHash) != sha256.Size*2 {
		t.Fatalf("stored token_hash = %q, want lowercase SHA-256 hex %q", storedTokenHash, expectedTokenHash)
	}
	if storedTokenHash == cookie.Value || strings.Contains(storedTokenHash, cookie.Value) {
		t.Fatal("sessions table stored the raw token instead of its SHA-256 digest")
	}
	var rawTokenRows int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM sessions WHERE token_hash = $1`, cookie.Value).Scan(&rawTokenRows); err != nil {
		t.Fatalf("count raw token rows: %v", err)
	}
	if rawTokenRows != 0 {
		t.Fatalf("sessions rows containing the raw token = %d, want 0", rawTokenRows)
	}
	storedExpiresAt = storedExpiresAt.UTC()
	if !storedExpiresAt.After(time.Now().UTC()) {
		t.Fatalf("expires_at = %v, want in the future", storedExpiresAt)
	}
	if storedExpiresAt.Before(before.Add(ttl).Add(-2*time.Second)) || storedExpiresAt.After(after.Add(ttl).Add(2*time.Second)) {
		t.Fatalf("expires_at = %v, want about now + TTL (%v..%v)", storedExpiresAt, before.Add(ttl), after.Add(ttl))
	}

	secondRec := performLoginRequest(router, marshalRegisterBody(t, normalizedEmail, plainPassword))
	if secondRec.Code != http.StatusOK {
		t.Fatalf("second login status = %d, want 200; body=%s", secondRec.Code, secondRec.Body.String())
	}
	secondCookie := loginSessionCookie(t, secondRec)
	if secondCookie.Value == cookie.Value {
		t.Fatal("two logins returned the same session token")
	}
	secondDigest := sha256.Sum256([]byte(secondCookie.Value))
	secondExpectedHash := hex.EncodeToString(secondDigest[:])
	if secondExpectedHash == storedTokenHash {
		t.Fatal("two logins produced the same token digest")
	}

	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM sessions WHERE user_id = $1`, userID).Scan(&sessionCount); err != nil {
		t.Fatalf("count sessions after second login: %v", err)
	}
	if sessionCount != 2 {
		t.Fatalf("sessions after two logins = %d, want 2", sessionCount)
	}
	var matchingRows int
	if err := db.QueryRowContext(ctx,
		`SELECT count(*) FROM sessions WHERE user_id = $1 AND token_hash IN ($2, $3)`,
		userID, storedTokenHash, secondExpectedHash,
	).Scan(&matchingRows); err != nil {
		t.Fatalf("count distinct stored hashes: %v", err)
	}
	if matchingRows != 2 {
		t.Fatalf("stored distinct token hashes = %d, want 2", matchingRows)
	}
}

func TestLoginCookieSecureConfigurationIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	ttl := 90*time.Minute + 500*time.Millisecond
	baseRouter := app.NewRouterWithConfig(store.New(db), config.SessionConfig{TTL: ttl, CookieSecure: false})

	rawEmail := "login.cookie." + randomSuffix(t) + "@example.com"
	const plainPassword = "CookieConfigPassword1"
	registerUserForLogin(t, ctx, db, baseRouter, rawEmail, plainPassword)

	for _, secure := range []bool{false, true} {
		name := "cookie_secure_false"
		if secure {
			name = "cookie_secure_true"
		}
		t.Run(name, func(t *testing.T) {
			router := app.NewRouterWithConfig(store.New(db), config.SessionConfig{TTL: ttl, CookieSecure: secure})
			rec := performLoginRequest(router, marshalRegisterBody(t, rawEmail, plainPassword))
			afterRequest := time.Now().UTC()
			if rec.Code != http.StatusOK {
				t.Fatalf("login status = %d, want 200; body=%s", rec.Code, rec.Body.String())
			}
			cookie := loginSessionCookie(t, rec)
			if cookie.Secure != secure {
				t.Fatalf("cookie.Secure = %v, want %v", cookie.Secure, secure)
			}
			if cookie.Path != "/" || !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode {
				t.Fatalf("cookie attributes = path:%q httpOnly:%v sameSite:%v", cookie.Path, cookie.HttpOnly, cookie.SameSite)
			}
			if cookie.Domain != "" {
				t.Fatalf("cookie.Domain = %q, want no Domain attribute", cookie.Domain)
			}
			if cookie.MaxAge != 5400 {
				t.Fatalf("cookie.MaxAge = %d, want floor(TTL seconds)=5400", cookie.MaxAge)
			}
			if time.Duration(cookie.MaxAge)*time.Second > ttl {
				t.Fatalf("cookie.MaxAge %ds exceeds TTL %v", cookie.MaxAge, ttl)
			}
			if cookie.Expires.IsZero() || cookie.Expires.After(afterRequest.Add(ttl)) {
				t.Fatalf("cookie.Expires = %v, want not after %v", cookie.Expires, afterRequest.Add(ttl))
			}
			rawSetCookie := rec.Header().Get("Set-Cookie")
			if !strings.Contains(rawSetCookie, "Path=/") ||
				!strings.Contains(rawSetCookie, "HttpOnly") ||
				!strings.Contains(rawSetCookie, "SameSite=Lax") ||
				strings.Contains(strings.ToLower(rawSetCookie), "domain=") {
				t.Fatalf("Set-Cookie attributes invalid: %s", rawSetCookie)
			}
			hasSecureAttribute := strings.Contains(rawSetCookie, "Secure")
			if hasSecureAttribute != secure {
				t.Fatalf("Set-Cookie Secure attribute present = %v, want %v; header=%s", hasSecureAttribute, secure, rawSetCookie)
			}
			if strings.Contains(rec.Body.String(), cookie.Value) {
				t.Fatal("response body contains the raw session token")
			}
		})
	}
}

func TestLoginFailureAndValidationAreGenericWithoutSessionsIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	ttl := time.Hour
	router := app.NewRouterWithConfig(store.New(db), config.SessionConfig{TTL: ttl, CookieSecure: false})

	rawEmail := "login.failure." + randomSuffix(t) + "@example.com"
	normalizedEmail := strings.ToLower(strings.TrimSpace(rawEmail))
	const plainPassword = "CorrectHorsePassword1"
	userID := registerUserForLogin(t, ctx, db, router, rawEmail, plainPassword)
	var originalHash string
	if err := db.QueryRowContext(ctx, `SELECT password_hash FROM users WHERE id = $1`, userID).Scan(&originalHash); err != nil {
		t.Fatalf("query user hash: %v", err)
	}

	var sessionsBefore int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM sessions WHERE user_id = $1`, userID).Scan(&sessionsBefore); err != nil {
		t.Fatalf("count sessions before failures: %v", err)
	}

	wrongRec := performLoginRequest(router, marshalRegisterBody(t, normalizedEmail, "WrongPassword123"))
	wrongError := assertLoginErrorEnvelope(t, wrongRec, http.StatusUnauthorized, apierror.CodeInvalidCredentials, false)
	if wrongError["message"] != apierror.MessageInvalidCredentials {
		t.Fatalf("wrong password message = %v, want generic %q", wrongError["message"], apierror.MessageInvalidCredentials)
	}
	assertNoInternalLeak(t, wrongRec.Body.String(), plainPassword, "WrongPassword123", normalizedEmail, originalHash, "password_hash")

	unknownEmail := "missing." + randomSuffix(t) + "@example.com"
	unknownRec := performLoginRequest(router, marshalRegisterBody(t, unknownEmail, plainPassword))
	unknownError := assertLoginErrorEnvelope(t, unknownRec, http.StatusUnauthorized, apierror.CodeInvalidCredentials, false)
	assertNoInternalLeak(t, unknownRec.Body.String(), plainPassword, unknownEmail, originalHash, "password_hash")
	if unknownError["code"] != wrongError["code"] || unknownError["message"] != wrongError["message"] {
		t.Fatalf("unknown email error = %#v, want identical to wrong password error %#v", unknownError, wrongError)
	}

	var sessionsAfterFailures int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM sessions WHERE user_id = $1`, userID).Scan(&sessionsAfterFailures); err != nil {
		t.Fatalf("count sessions after failures: %v", err)
	}
	if sessionsAfterFailures != sessionsBefore {
		t.Fatalf("sessions changed after failed logins: before=%d after=%d", sessionsBefore, sessionsAfterFailures)
	}

	const sentinelPassword = "SecretValidationPassword"
	cases := []struct {
		name string
		body string
	}{
		{name: "missing password field", body: `{"email":"` + normalizedEmail + `"}`},
		{name: "missing email field", body: `{"password":"` + sentinelPassword + `"}`},
		{name: "empty email", body: marshalRegisterBody(t, "", sentinelPassword)},
		{name: "invalid email", body: marshalRegisterBody(t, "not-an-email", sentinelPassword)},
		{name: "empty password", body: marshalRegisterBody(t, normalizedEmail, "")},
		{name: "short password", body: marshalRegisterBody(t, normalizedEmail, "1234567")},
		{name: "malformed json", body: `{"email":"` + normalizedEmail + `","password":"` + sentinelPassword + `"`},
		{name: "trailing json", body: `{"email":"` + normalizedEmail + `","password":"` + sentinelPassword + `"} {}`},
		{name: "wrong password type", body: `{"email":"` + normalizedEmail + `","password":12345678}`},
		{name: "wrong email type", body: `{"email":12345,"password":"` + sentinelPassword + `"}`},
		{name: "unknown field", body: `{"email":"` + normalizedEmail + `","password":"` + sentinelPassword + `","remember":true}`},
		{name: "oversized body", body: `{"email":"` + normalizedEmail + `","password":"` + strings.Repeat("x", auth.MaxJSONBodyBytes) + `"}`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := performLoginRequest(router, tc.body)
			assertLoginErrorEnvelope(t, rec, http.StatusBadRequest, apierror.CodeValidationError, true)
			envelope := decodeRegisterJSON(t, rec.Body.Bytes())
			errorObject := envelope["error"].(map[string]any)
			details, ok := errorObject["details"].(map[string]any)
			if !ok || len(details) == 0 {
				t.Fatalf("validation details = %#v, want non-empty object", errorObject["details"])
			}
			for field, rawMessage := range details {
				message, _ := rawMessage.(string)
				if strings.TrimSpace(field) == "" || strings.TrimSpace(message) == "" {
					t.Fatalf("validation detail = (%q, %#v), want non-empty field and message", field, rawMessage)
				}
			}
			assertNoInternalLeak(t, rec.Body.String(), sentinelPassword, normalizedEmail, "not-an-email", "1234567", originalHash)
		})
	}

	var sessionsAfterValidation int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM sessions WHERE user_id = $1`, userID).Scan(&sessionsAfterValidation); err != nil {
		t.Fatalf("count sessions after validation failures: %v", err)
	}
	if sessionsAfterValidation != sessionsBefore {
		t.Fatalf("sessions changed after validation errors: before=%d after=%d", sessionsBefore, sessionsAfterValidation)
	}
}

type failingSessionRepository struct {
	*store.Store
	err error
}

func (f failingSessionRepository) CreateSession(context.Context, int64, [sha256.Size]byte, time.Time) (store.Session, error) {
	return store.Session{}, f.err
}

func TestLoginSessionInsertFailureReturnsGeneric500WithoutCookieIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := app.NewRouterWithConfig(store.New(db), config.SessionConfig{TTL: time.Hour, CookieSecure: false})

	rawEmail := "login.insert.failure." + randomSuffix(t) + "@example.com"
	normalizedEmail := strings.ToLower(strings.TrimSpace(rawEmail))
	const plainPassword = "InsertFailurePassword1"
	userID := registerUserForLogin(t, ctx, db, router, rawEmail, plainPassword)

	failingRepo := failingSessionRepository{
		Store: store.New(db),
		err:   errors.New("session insert failed"),
	}
	failingRouter := app.NewRouterWithConfig(failingRepo, config.SessionConfig{TTL: time.Hour, CookieSecure: false})
	rec := performLoginRequest(failingRouter, marshalRegisterBody(t, normalizedEmail, plainPassword))
	errorObject := assertLoginErrorEnvelope(t, rec, http.StatusInternalServerError, apierror.CodeInternalError, false)
	if errorObject["message"] != apierror.MessageInternalError {
		t.Fatalf("500 message = %v, want generic %q", errorObject["message"], apierror.MessageInternalError)
	}
	assertNoInternalLeak(t, rec.Body.String(), plainPassword, normalizedEmail, "session insert failed")

	var sessionCount int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM sessions WHERE user_id = $1`, userID).Scan(&sessionCount); err != nil {
		t.Fatalf("count sessions after insert failure: %v", err)
	}
	if sessionCount != 0 {
		t.Fatalf("sessions after insert failure = %d, want 0", sessionCount)
	}
}
