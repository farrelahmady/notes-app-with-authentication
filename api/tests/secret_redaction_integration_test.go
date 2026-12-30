package tests

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"peo.local/app/internal/app"
	"peo.local/app/internal/auth"
	"peo.local/app/internal/auth/password"
	"peo.local/app/internal/config"
	"peo.local/app/internal/notes"
	"peo.local/app/internal/store"
)

// TestAuthSessionSecretsAreNotLoggedOrReturnedIntegration closes the logging
// and response-projection gap for this Story: it runs a full register/login/
// session/notes/logout/replay flow with sensitive headers and query values,
// captures the application logger, and verifies that only safe request
// metadata is logged while the database stores only an Argon2id hash.
func TestAuthSessionSecretsAreNotLoggedOrReturnedIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := app.NewRouterWithConfig(
		store.New(db),
		config.SessionConfig{TTL: time.Hour, CookieSecure: false},
		notes.NewPostgresStore(db),
	)

	runID := randomSuffix(t)
	rawEmail := "  Log.Redaction+" + runID + "@Example.COM \t"
	normalizedEmail := strings.ToLower(strings.TrimSpace(rawEmail))
	plainPassword := "LogRedaction-Password-" + runID
	authorizationSecret := "Bearer sentinel-auth-" + runID
	forgedCookieValue := "forged-cookie-" + runID
	forgedCookieHeader := auth.SessionCookieName + "=" + forgedCookieValue
	querySecret := "sentinel-query-" + runID

	var logs bytes.Buffer
	previousLogOutput := log.Writer()
	log.SetOutput(&logs)
	defer log.SetOutput(previousLogOutput)

	// Registration must persist only an Argon2id hash and never echo or log
	// credential material.
	registerRec := performRegisterRequest(router, marshalRegisterBody(t, rawEmail, plainPassword))
	if registerRec.Code != http.StatusCreated {
		t.Fatalf("register status = %d, want 201; body=%s", registerRec.Code, registerRec.Body.String())
	}
	registerBody := registerRec.Body.String()

	var userID int64
	var storedHash string
	if err := db.QueryRowContext(
		ctx,
		`SELECT id, password_hash FROM users WHERE lower(email) = $1`,
		normalizedEmail,
	).Scan(&userID, &storedHash); err != nil {
		t.Fatalf("query registered user: %v", err)
	}
	cleanupUserByID(t, db, userID)
	if !strings.HasPrefix(storedHash, "$argon2id$v=19$m=19456,t=2,p=1$") {
		t.Fatalf("stored password_hash = %q, want Argon2id PHC prefix", storedHash)
	}
	if storedHash == plainPassword || strings.Contains(storedHash, plainPassword) {
		t.Fatal("stored password_hash contains the plaintext password")
	}
	if ok, err := password.Verify(plainPassword, storedHash); err != nil || !ok {
		t.Fatalf("stored password_hash does not verify the password: ok=%v err=%v", ok, err)
	}

	// Login with extra Authorization/Cookie headers must still succeed and
	// must never return or log those values or the raw token.
	loginReq := httptest.NewRequest(
		http.MethodPost,
		"/api/v1/auth/login",
		strings.NewReader(marshalRegisterBody(t, normalizedEmail, plainPassword)),
	)
	loginReq.Header.Set("Content-Type", "application/json")
	loginReq.Header.Set("Authorization", authorizationSecret)
	loginReq.Header.Set("Cookie", forgedCookieHeader)
	loginRec := httptest.NewRecorder()
	router.ServeHTTP(loginRec, loginReq)
	if loginRec.Code != http.StatusOK {
		t.Fatalf("login status = %d, want 200; body=%s", loginRec.Code, loginRec.Body.String())
	}
	loginCookie := loginSessionCookie(t, loginRec)
	token := loginCookie.Value
	tokenDigest := sha256.Sum256([]byte(token))
	tokenHashHex := hex.EncodeToString(tokenDigest[:])

	// Authenticated /me and note search carry Cookie, Authorization, and query
	// secrets that must not appear in responses or logs.
	meReq := httptest.NewRequest(
		http.MethodGet,
		"/api/v1/auth/me?access_token="+querySecret,
		nil,
	)
	meReq.Header.Set("Authorization", authorizationSecret)
	meReq.Header.Set("Cookie", auth.SessionCookieName+"="+token)
	meRec := httptest.NewRecorder()
	router.ServeHTTP(meRec, meReq)
	if meRec.Code != http.StatusOK {
		t.Fatalf("me status = %d, want 200; body=%s", meRec.Code, meRec.Body.String())
	}
	if !strings.Contains(meRec.Body.String(), normalizedEmail) {
		t.Fatalf("me response missing normalized email: %s", meRec.Body.String())
	}

	searchReq := httptest.NewRequest(
		http.MethodGet,
		"/api/v1/notes?q="+querySecret,
		nil,
	)
	searchReq.Header.Set("Authorization", authorizationSecret)
	searchReq.Header.Set("Cookie", auth.SessionCookieName+"="+token)
	searchRec := httptest.NewRecorder()
	router.ServeHTTP(searchRec, searchReq)
	if searchRec.Code != http.StatusOK {
		t.Fatalf("search status = %d, want 200; body=%s", searchRec.Code, searchRec.Body.String())
	}

	// Logout clears the cookie and revokes the session; replaying the captured
	// token must return the standard 401 without echoing any secret.
	logoutReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/logout", nil)
	logoutReq.Header.Set("Authorization", authorizationSecret)
	logoutReq.Header.Set("Cookie", auth.SessionCookieName+"="+token)
	logoutRec := httptest.NewRecorder()
	router.ServeHTTP(logoutRec, logoutReq)
	if logoutRec.Code != http.StatusNoContent {
		t.Fatalf("logout status = %d, want 204; body=%s", logoutRec.Code, logoutRec.Body.String())
	}
	if logoutRec.Body.Len() != 0 {
		t.Fatalf("logout body = %q, want empty", logoutRec.Body.String())
	}

	replayReq := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	replayReq.Header.Set("Authorization", authorizationSecret)
	replayReq.Header.Set("Cookie", auth.SessionCookieName+"="+token)
	replayRec := httptest.NewRecorder()
	router.ServeHTTP(replayRec, replayReq)
	if replayRec.Code != http.StatusUnauthorized {
		t.Fatalf("replay status = %d, want 401; body=%s", replayRec.Code, replayRec.Body.String())
	}

	forgedReq := httptest.NewRequest(http.MethodGet, "/api/v1/notes", nil)
	forgedReq.Header.Set("Cookie", forgedCookieHeader)
	forgedRec := httptest.NewRecorder()
	router.ServeHTTP(forgedRec, forgedReq)
	if forgedRec.Code != http.StatusUnauthorized {
		t.Fatalf("forged cookie status = %d, want 401; body=%s", forgedRec.Code, forgedRec.Body.String())
	}

	logText := logs.String()
	if !strings.Contains(logText, `route="/api/v1/auth/login"`) ||
		!strings.Contains(logText, `route="/api/v1/auth/me"`) ||
		!strings.Contains(logText, `route="/api/v1/notes"`) ||
		!strings.Contains(logText, "method=POST") ||
		!strings.Contains(logText, "status=401") ||
		!strings.Contains(logText, "request_id=") ||
		!strings.Contains(logText, "duration_ms=") {
		t.Fatalf("request metadata logs missing expected fields: %s", logText)
	}

	responseBodies := []string{
		registerBody,
		loginRec.Body.String(),
		meRec.Body.String(),
		searchRec.Body.String(),
		replayRec.Body.String(),
		forgedRec.Body.String(),
	}
	secrets := []string{
		plainPassword,
		storedHash,
		token,
		tokenHashHex,
		authorizationSecret,
		forgedCookieValue,
		querySecret,
	}
	for _, secret := range secrets {
		if secret == "" {
			continue
		}
		if strings.Contains(logText, secret) {
			t.Fatalf("application log leaked secret %q: %s", secret, logText)
		}
		for _, body := range responseBodies {
			if strings.Contains(body, secret) {
				t.Fatalf("response body leaked secret %q: %s", secret, body)
			}
		}
	}
	lowerLog := strings.ToLower(logText)
	for _, marker := range []string{"password", "token_hash", "authorization:", "cookie:", "bearer "} {
		if strings.Contains(lowerLog, marker) {
			t.Fatalf("application log contains sensitive marker %q: %s", marker, logText)
		}
	}
	for _, body := range responseBodies {
		for _, marker := range []string{`"password"`, `"password_hash"`, `"token"`, `"token_hash"`, "$argon2id$"} {
			if strings.Contains(strings.ToLower(body), marker) {
				t.Fatalf("response body contains sensitive field/material %q: %s", marker, body)
			}
		}
	}
}
