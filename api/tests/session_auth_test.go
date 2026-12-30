package tests

import (
	"context"
	"database/sql"
	"encoding/hex"
	"encoding/json"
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

const sessionAuthTestPasswordHash = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA"

func createSessionAuthTestUser(t *testing.T, ctx context.Context, db *sql.DB, label string) store.User {
	t.Helper()
	user, err := store.New(db).CreateUser(
		ctx,
		label+"."+randomSuffix(t)+"@example.com",
		sessionAuthTestPasswordHash,
	)
	if err != nil {
		t.Fatalf("create user: %v", err)
	}
	cleanupUserByID(t, db, user.ID)
	return user
}

func createSessionAuthTestSession(t *testing.T, ctx context.Context, db *sql.DB, userID int64, token string, expiresAt time.Time) store.Session {
	t.Helper()
	created, err := store.New(db).CreateSession(ctx, userID, session.HashToken(token), expiresAt)
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	return created
}

func newSessionAuthTestToken(t *testing.T) string {
	t.Helper()
	token, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("GenerateToken: %v", err)
	}
	return token
}

func sessionAuthTokenHashHex(token string) string {
	digest := session.HashToken(token)
	return hex.EncodeToString(digest[:])
}

func performSessionAuthRequest(router http.Handler, method, target, token string, includeCookie bool) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, target, nil)
	if includeCookie {
		req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: token})
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func assertSessionAuthUnauthorized(t *testing.T, rec *httptest.ResponseRecorder, forbidden ...string) {
	t.Helper()
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401; body=%s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	if got := rec.Header().Values("Set-Cookie"); len(got) != 0 {
		t.Fatalf("Set-Cookie = %v, want no cookie on 401", got)
	}
	headerID := rec.Header().Get(httpapi.RequestIDHeader)
	if len(headerID) != 32 {
		t.Fatalf("X-Request-ID = %q, want 32 chars", headerID)
	}
	envelope := decodeRegisterJSON(t, rec.Body.Bytes())
	if len(envelope) != 1 {
		t.Fatalf("401 envelope keys = %v, want only error", envelope)
	}
	errorObject, ok := envelope["error"].(map[string]any)
	if !ok {
		t.Fatalf("401 missing error object: %s", rec.Body.String())
	}
	if len(errorObject) != 3 {
		t.Fatalf("401 error keys = %v, want only code, message, requestId", errorObject)
	}
	if errorObject["code"] != apierror.CodeUnauthenticated {
		t.Fatalf("error.code = %v, want UNAUTHENTICATED", errorObject["code"])
	}
	if errorObject["message"] != apierror.MessageUnauthenticated {
		t.Fatalf("error.message = %v, want %q", errorObject["message"], apierror.MessageUnauthenticated)
	}
	if errorObject["requestId"] != headerID {
		t.Fatalf("error.requestId = %v, want %q", errorObject["requestId"], headerID)
	}
	if _, hasDetails := errorObject["details"]; hasDetails {
		t.Fatalf("401 must not include details: %s", rec.Body.String())
	}
	assertNoInternalLeak(t, rec.Body.String(), forbidden...)
}

func assertSessionSuccessEnvelope(t *testing.T, rec *httptest.ResponseRecorder, wantUser store.User) {
	t.Helper()
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	if got := rec.Header().Values("Set-Cookie"); len(got) != 0 {
		t.Fatalf("Set-Cookie = %v, want no cookie on session status", got)
	}
	headerID := rec.Header().Get(httpapi.RequestIDHeader)
	if len(headerID) != 32 {
		t.Fatalf("X-Request-ID = %q, want 32 chars", headerID)
	}
	envelope := decodeRegisterJSON(t, rec.Body.Bytes())
	if len(envelope) != 2 {
		t.Fatalf("success envelope keys = %v, want data and meta", envelope)
	}
	data, ok := envelope["data"].(map[string]any)
	if !ok || len(data) != 2 {
		t.Fatalf("data = %#v, want only id and email", envelope["data"])
	}
	if data["id"] != strconv.FormatInt(wantUser.ID, 10) {
		t.Fatalf("data.id = %v, want %q", data["id"], strconv.FormatInt(wantUser.ID, 10))
	}
	if data["email"] != wantUser.Email {
		t.Fatalf("data.email = %v, want %q", data["email"], wantUser.Email)
	}
	meta, ok := envelope["meta"].(map[string]any)
	if !ok || len(meta) != 1 || meta["requestId"] != headerID {
		t.Fatalf("meta = %#v, want requestId %q", envelope["meta"], headerID)
	}
}

func TestSessionStatusRejectsInvalidSessionsUniformlyIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := app.NewRouterWithConfig(store.New(db), config.SessionConfig{TTL: time.Hour, CookieSecure: false})
	user := createSessionAuthTestUser(t, ctx, db, "session.status.invalid")

	now := time.Now().UTC()
	activeToken := newSessionAuthTestToken(t)
	createSessionAuthTestSession(t, ctx, db, user.ID, activeToken, now.Add(time.Hour))

	revokedToken := newSessionAuthTestToken(t)
	revoked := createSessionAuthTestSession(t, ctx, db, user.ID, revokedToken, now.Add(time.Hour))
	if _, err := db.ExecContext(ctx, `UPDATE sessions SET revoked_at = now() WHERE id = $1`, revoked.ID); err != nil {
		t.Fatalf("revoke session: %v", err)
	}

	expiredToken := newSessionAuthTestToken(t)
	createSessionAuthTestSession(t, ctx, db, user.ID, expiredToken, now.Add(-time.Minute))

	unknownToken := newSessionAuthTestToken(t)
	oversizedToken := strings.Repeat("a", auth.MaxSessionTokenLength+1)

	forbidden := []string{
		user.Email,
		sessionAuthTestPasswordHash,
		activeToken, sessionAuthTokenHashHex(activeToken),
		revokedToken, sessionAuthTokenHashHex(revokedToken),
		expiredToken, sessionAuthTokenHashHex(expiredToken),
		unknownToken, sessionAuthTokenHashHex(unknownToken),
		"password", "token_hash", "expires_at",
	}

	cases := []struct {
		name  string
		apply func(*http.Request)
	}{
		{name: "missing cookie", apply: func(*http.Request) {}},
		{name: "wrong cookie name", apply: func(req *http.Request) {
			req.AddCookie(&http.Cookie{Name: "other", Value: activeToken})
		}},
		{name: "empty cookie", apply: func(req *http.Request) {
			req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: ""})
		}},
		{name: "malformed cookie header", apply: func(req *http.Request) {
			req.Header.Set("Cookie", `session="unterminated`)
		}},
		{name: "oversized cookie value", apply: func(req *http.Request) {
			req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: oversizedToken})
		}},
		{name: "unknown token", apply: func(req *http.Request) {
			req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: unknownToken})
		}},
		{name: "revoked session", apply: func(req *http.Request) {
			req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: revokedToken})
		}},
		{name: "expired session", apply: func(req *http.Request) {
			req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: expiredToken})
		}},
		{name: "tampered active token", apply: func(req *http.Request) {
			req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: activeToken + "x"})
		}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/api/v1/auth/session", nil)
			tc.apply(req)
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			assertSessionAuthUnauthorized(t, rec, append(forbidden, oversizedToken)...)

			// Logout must reject the same invalid session variants without clearing cookies.
			logoutReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/logout", nil)
			tc.apply(logoutReq)
			logoutRec := httptest.NewRecorder()
			router.ServeHTTP(logoutRec, logoutReq)
			assertSessionAuthUnauthorized(t, logoutRec, append(forbidden, oversizedToken)...)
		})
	}
}

func TestSessionStatusReturnsOnlySessionOwnerPublicDataIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := app.NewRouterWithConfig(store.New(db), config.SessionConfig{TTL: time.Hour, CookieSecure: false})
	owner := createSessionAuthTestUser(t, ctx, db, "session.owner")
	other := createSessionAuthTestUser(t, ctx, db, "session.other")

	token := newSessionAuthTestToken(t)
	created := createSessionAuthTestSession(t, ctx, db, owner.ID, token, time.Now().UTC().Add(time.Hour))

	req := httptest.NewRequest(
		http.MethodGet,
		"/api/v1/auth/session?id="+strconv.FormatInt(other.ID, 10)+
			"&userId="+strconv.FormatInt(other.ID, 10)+
			"&sessionId="+strconv.FormatInt(created.ID, 10),
		strings.NewReader(`{"id":`+strconv.FormatInt(other.ID, 10)+`}`),
	)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-User-ID", strconv.FormatInt(other.ID, 10))
	req.Header.Set("X-Session-ID", strconv.FormatInt(created.ID, 10))
	req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: token})
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	assertSessionSuccessEnvelope(t, rec, owner)
	forbidden := []string{
		other.Email,
		sessionAuthTestPasswordHash,
		token,
		sessionAuthTokenHashHex(token),
		"password",
		"token_hash",
		"expires_at",
		"sessionId",
	}
	assertNoInternalLeak(t, rec.Body.String(), forbidden...)
}

func TestSessionStatusMissingUserRecordReturns401Integration(t *testing.T) {
	_, db := newStoreTestDB(t)
	handler := auth.NewHandler(auth.NewService(store.New(db)))

	req := httptest.NewRequest(http.MethodGet, "/api/v1/auth/session", nil)
	req = req.WithContext(auth.WithPrincipal(req.Context(), auth.Principal{UserID: 999999999, SessionID: 1}))
	rec := httptest.NewRecorder()
	handler.Session(rec, req)

	assertSessionAuthUnauthorized(t, rec)
}

func TestLogoutRevokesOnlyCurrentSessionAndClearsCookieIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := app.NewRouterWithConfig(store.New(db), config.SessionConfig{TTL: time.Hour, CookieSecure: false})

	user := createSessionAuthTestUser(t, ctx, db, "logout.owner")
	otherUser := createSessionAuthTestUser(t, ctx, db, "logout.other")

	now := time.Now().UTC()
	currentToken := newSessionAuthTestToken(t)
	currentSession := createSessionAuthTestSession(t, ctx, db, user.ID, currentToken, now.Add(time.Hour))
	sameUserOtherToken := newSessionAuthTestToken(t)
	sameUserOtherSession := createSessionAuthTestSession(t, ctx, db, user.ID, sameUserOtherToken, now.Add(time.Hour))
	otherUserToken := newSessionAuthTestToken(t)
	otherUserSession := createSessionAuthTestSession(t, ctx, db, otherUser.ID, otherUserToken, now.Add(time.Hour))

	req := httptest.NewRequest(
		http.MethodPost,
		"/api/v1/auth/logout?id="+strconv.FormatInt(otherUser.ID, 10)+
			"&sessionId="+strconv.FormatInt(sameUserOtherSession.ID, 10),
		strings.NewReader(`{"userId":`+strconv.FormatInt(otherUser.ID, 10)+`,"sessionId":`+strconv.FormatInt(sameUserOtherSession.ID, 10)+`}`),
	)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-User-ID", strconv.FormatInt(otherUser.ID, 10))
	req.Header.Set("X-Session-ID", strconv.FormatInt(sameUserOtherSession.ID, 10))
	req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: currentToken})
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusNoContent {
		t.Fatalf("logout status = %d, want 204; body=%s", rec.Code, rec.Body.String())
	}
	if rec.Body.Len() != 0 {
		t.Fatalf("logout body = %q, want empty body for 204", rec.Body.String())
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	headerID := rec.Header().Get(httpapi.RequestIDHeader)
	if len(headerID) != 32 {
		t.Fatalf("X-Request-ID = %q, want 32 chars", headerID)
	}
	assertNoInternalLeak(t, rec.Body.String(),
		currentToken,
		sessionAuthTokenHashHex(currentToken),
		user.Email,
		sessionAuthTestPasswordHash,
		"password",
		"token_hash",
	)

	setCookies := rec.Header().Values("Set-Cookie")
	if len(setCookies) != 1 {
		t.Fatalf("Set-Cookie headers = %v, want exactly 1 clearing cookie", setCookies)
	}
	rawSetCookie := setCookies[0]
	for _, attribute := range []string{
		auth.SessionCookieName + "=;",
		"Path=/",
		"Max-Age=0",
		"HttpOnly",
		"SameSite=Lax",
	} {
		if !strings.Contains(rawSetCookie, attribute) {
			t.Fatalf("Set-Cookie = %q, missing %q", rawSetCookie, attribute)
		}
	}
	if strings.Contains(strings.ToLower(rawSetCookie), "domain=") {
		t.Fatalf("Set-Cookie = %q, must not set Domain", rawSetCookie)
	}
	if strings.Contains(rawSetCookie, "Secure") {
		t.Fatalf("Set-Cookie = %q, must not be Secure for HTTP with CookieSecure=false", rawSetCookie)
	}
	if strings.Contains(rawSetCookie, "Max-Age=-1") {
		t.Fatalf("Set-Cookie = %q, Max-Age must render as 0", rawSetCookie)
	}
	cookies := rec.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("parsed cookies = %d, want 1", len(cookies))
	}
	cookie := cookies[0]
	if cookie.Name != auth.SessionCookieName || cookie.Value != "" {
		t.Fatalf("cookie = name:%q value:%q, want empty session cookie", cookie.Name, cookie.Value)
	}
	if cookie.Path != "/" || cookie.Domain != "" {
		t.Fatalf("cookie = path:%q domain:%q, want path=/ and no domain", cookie.Path, cookie.Domain)
	}
	if !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode || cookie.Secure {
		t.Fatalf("cookie = httpOnly:%v sameSite:%v secure:%v, want true/Lax/false", cookie.HttpOnly, cookie.SameSite, cookie.Secure)
	}
	if cookie.MaxAge != -1 {
		t.Fatalf("cookie.MaxAge = %d, want -1 (Max-Age=0)", cookie.MaxAge)
	}
	if cookie.Expires.IsZero() || !cookie.Expires.Before(time.Now().UTC().Add(-time.Minute)) {
		t.Fatalf("cookie.Expires = %v, want a past timestamp", cookie.Expires)
	}

	var currentRevoked sql.NullTime
	if err := db.QueryRowContext(ctx, `SELECT revoked_at FROM sessions WHERE id = $1`, currentSession.ID).Scan(&currentRevoked); err != nil {
		t.Fatalf("load current session after logout: %v", err)
	}
	if !currentRevoked.Valid {
		t.Fatal("current session revoked_at after logout is NULL, want revoked timestamp")
	}
	for _, survivor := range []struct {
		name string
		id   int64
	}{
		{name: "same user other session", id: sameUserOtherSession.ID},
		{name: "other user session", id: otherUserSession.ID},
	} {
		var revoked sql.NullTime
		if err := db.QueryRowContext(ctx, `SELECT revoked_at FROM sessions WHERE id = $1`, survivor.id).Scan(&revoked); err != nil {
			t.Fatalf("load %s: %v", survivor.name, err)
		}
		if revoked.Valid {
			t.Fatalf("%s revoked_at after logout = %v, want NULL", survivor.name, revoked.Time)
		}
	}

	// Reusing the logged-out cookie must be rejected by both protected endpoints.
	assertSessionAuthUnauthorized(t, performSessionAuthRequest(router, http.MethodGet, "/api/v1/auth/session", currentToken, true), currentToken)
	assertSessionAuthUnauthorized(t, performSessionAuthRequest(router, http.MethodPost, "/api/v1/auth/logout", currentToken, true), currentToken)

	// Other sessions remain fully usable.
	assertSessionSuccessEnvelope(t, performSessionAuthRequest(router, http.MethodGet, "/api/v1/auth/session", sameUserOtherToken, true), user)
	assertSessionSuccessEnvelope(t, performSessionAuthRequest(router, http.MethodGet, "/api/v1/auth/session", otherUserToken, true), otherUser)
}

func TestLogoutClearCookieSecureAttributeIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	user := createSessionAuthTestUser(t, ctx, db, "logout.secure")

	cases := []struct {
		name         string
		configSecure bool
		requestURL   string
		wantSecure   bool
	}{
		{
			name:         "http without forced secure",
			configSecure: false,
			requestURL:   "http://example.com/api/v1/auth/logout",
			wantSecure:   false,
		},
		{
			name:         "https request without forced secure",
			configSecure: false,
			requestURL:   "https://example.com/api/v1/auth/logout",
			wantSecure:   true,
		},
		{
			name:         "http with forced secure configuration",
			configSecure: true,
			requestURL:   "http://example.com/api/v1/auth/logout",
			wantSecure:   true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			router := app.NewRouterWithConfig(store.New(db), config.SessionConfig{TTL: time.Hour, CookieSecure: tc.configSecure})
			token := newSessionAuthTestToken(t)
			createSessionAuthTestSession(t, ctx, db, user.ID, token, time.Now().UTC().Add(time.Hour))

			req := httptest.NewRequest(http.MethodPost, tc.requestURL, nil)
			req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: token})
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)

			if rec.Code != http.StatusNoContent {
				t.Fatalf("logout status = %d, want 204; body=%s", rec.Code, rec.Body.String())
			}
			if rec.Body.Len() != 0 {
				t.Fatalf("logout body = %q, want empty body", rec.Body.String())
			}
			rawSetCookie := rec.Header().Get("Set-Cookie")
			if !strings.Contains(rawSetCookie, "Max-Age=0") || !strings.Contains(rawSetCookie, "HttpOnly") || !strings.Contains(rawSetCookie, "SameSite=Lax") {
				t.Fatalf("Set-Cookie = %q, missing clearing attributes", rawSetCookie)
			}
			hasSecureAttribute := strings.Contains(rawSetCookie, "Secure")
			if hasSecureAttribute != tc.wantSecure {
				t.Fatalf("Set-Cookie Secure present = %v, want %v; header=%q", hasSecureAttribute, tc.wantSecure, rawSetCookie)
			}
			cookies := rec.Result().Cookies()
			if len(cookies) != 1 || cookies[0].Secure != tc.wantSecure || cookies[0].MaxAge != -1 {
				t.Fatalf("parsed clearing cookie = %#v, want secure=%v maxAge=-1", cookies, tc.wantSecure)
			}
		})
	}
}

func TestStoreRevokeSessionByIDForUserIsScopedAndIdempotentIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	repo := store.New(db)
	owner := createSessionAuthTestUser(t, ctx, db, "store.revoke.owner")
	other := createSessionAuthTestUser(t, ctx, db, "store.revoke.other")

	token := newSessionAuthTestToken(t)
	created := createSessionAuthTestSession(t, ctx, db, owner.ID, token, time.Now().UTC().Add(time.Hour))

	// Wrong user ID must not revoke the owner's session.
	if err := repo.RevokeByIDForUser(ctx, created.ID, other.ID); err != nil {
		t.Fatalf("RevokeByIDForUser wrong user error = %v", err)
	}
	var revoked sql.NullTime
	if err := db.QueryRowContext(ctx, `SELECT revoked_at FROM sessions WHERE id = $1`, created.ID).Scan(&revoked); err != nil {
		t.Fatalf("load session after wrong-user revoke: %v", err)
	}
	if revoked.Valid {
		t.Fatalf("revoked_at after wrong-user revoke = %v, want NULL", revoked.Time)
	}

	if err := repo.RevokeByIDForUser(ctx, created.ID, owner.ID); err != nil {
		t.Fatalf("RevokeByIDForUser owner error = %v", err)
	}
	var firstRevokedAt time.Time
	if err := db.QueryRowContext(ctx, `SELECT revoked_at FROM sessions WHERE id = $1`, created.ID).Scan(&firstRevokedAt); err != nil {
		t.Fatalf("load session after owner revoke: %v", err)
	}
	if firstRevokedAt.IsZero() {
		t.Fatal("revoked_at after owner revoke is zero, want timestamp")
	}
	if err := repo.RevokeByIDForUser(ctx, created.ID, owner.ID); err != nil {
		t.Fatalf("RevokeByIDForUser repeated error = %v, want idempotent nil", err)
	}
	var repeatedRevokedAt time.Time
	if err := db.QueryRowContext(ctx, `SELECT revoked_at FROM sessions WHERE id = $1`, created.ID).Scan(&repeatedRevokedAt); err != nil {
		t.Fatalf("load session after repeated revoke: %v", err)
	}
	if !repeatedRevokedAt.Equal(firstRevokedAt) {
		t.Fatalf("repeated revoke changed revoked_at: got %v, want %v", repeatedRevokedAt, firstRevokedAt)
	}
}

type failingSessionAuthRepository struct {
	*store.Store
	publicUserErr error
	deleteErr     error
}

func (f failingSessionAuthRepository) GetPublicUserByID(ctx context.Context, userID int64) (store.User, error) {
	if f.publicUserErr != nil {
		return store.User{}, f.publicUserErr
	}
	return f.Store.GetPublicUserByID(ctx, userID)
}

func (f failingSessionAuthRepository) RevokeByIDForUser(ctx context.Context, sessionID, userID int64) error {
	if f.deleteErr != nil {
		return f.deleteErr
	}
	return f.Store.RevokeByIDForUser(ctx, sessionID, userID)
}

func TestSessionAndLogoutDatabaseFailuresReturnGeneric500Integration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	user := createSessionAuthTestUser(t, ctx, db, "session.db.failure")

	t.Run("session status lookup failure", func(t *testing.T) {
		token := newSessionAuthTestToken(t)
		createSessionAuthTestSession(t, ctx, db, user.ID, token, time.Now().UTC().Add(time.Hour))
		repo := failingSessionAuthRepository{
			Store:         store.New(db),
			publicUserErr: errors.New("public user lookup failed SQL detail"),
		}
		router := app.NewRouterWithConfig(repo, config.SessionConfig{TTL: time.Hour, CookieSecure: false})
		rec := performSessionAuthRequest(router, http.MethodGet, "/api/v1/auth/session", token, true)

		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("status = %d, want 500; body=%s", rec.Code, rec.Body.String())
		}
		headerID := rec.Header().Get(httpapi.RequestIDHeader)
		envelope := decodeRegisterJSON(t, rec.Body.Bytes())
		errorObject, ok := envelope["error"].(map[string]any)
		if !ok {
			t.Fatalf("500 missing error object: %s", rec.Body.String())
		}
		if errorObject["code"] != apierror.CodeInternalError || errorObject["message"] != apierror.MessageInternalError {
			t.Fatalf("500 error = %#v, want INTERNAL_ERROR generic message", errorObject)
		}
		if errorObject["requestId"] != headerID {
			t.Fatalf("error.requestId = %v, want %q", errorObject["requestId"], headerID)
		}
		if _, hasDetails := errorObject["details"]; hasDetails {
			t.Fatalf("500 must not include details: %s", rec.Body.String())
		}
		assertNoInternalLeak(t, rec.Body.String(), token, user.Email, "public user lookup failed", "SQL")
	})

	t.Run("logout revoke failure", func(t *testing.T) {
		token := newSessionAuthTestToken(t)
		created := createSessionAuthTestSession(t, ctx, db, user.ID, token, time.Now().UTC().Add(time.Hour))
		repo := failingSessionAuthRepository{
			Store:     store.New(db),
			deleteErr: errors.New("revoke session failed SQL detail"),
		}
		router := app.NewRouterWithConfig(repo, config.SessionConfig{TTL: time.Hour, CookieSecure: false})
		rec := performSessionAuthRequest(router, http.MethodPost, "/api/v1/auth/logout", token, true)

		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("status = %d, want 500; body=%s", rec.Code, rec.Body.String())
		}
		if got := rec.Header().Values("Set-Cookie"); len(got) != 0 {
			t.Fatalf("Set-Cookie = %v, want none when logout fails", got)
		}
		headerID := rec.Header().Get(httpapi.RequestIDHeader)
		envelope := decodeRegisterJSON(t, rec.Body.Bytes())
		errorObject, ok := envelope["error"].(map[string]any)
		if !ok {
			t.Fatalf("500 missing error object: %s", rec.Body.String())
		}
		if errorObject["code"] != apierror.CodeInternalError || errorObject["message"] != apierror.MessageInternalError {
			t.Fatalf("500 error = %#v, want INTERNAL_ERROR generic message", errorObject)
		}
		if errorObject["requestId"] != headerID {
			t.Fatalf("error.requestId = %v, want %q", errorObject["requestId"], headerID)
		}
		assertNoInternalLeak(t, rec.Body.String(), token, user.Email, "revoke session failed", "SQL")

		var revoked sql.NullTime
		if err := db.QueryRowContext(ctx, `SELECT revoked_at FROM sessions WHERE id = $1`, created.ID).Scan(&revoked); err != nil {
			t.Fatalf("load session after failed logout: %v", err)
		}
		if revoked.Valid {
			t.Fatalf("revoked_at after failed logout = %v, want NULL", revoked.Time)
		}
	})
}

func TestPublicRegisterAndLoginFlowWithoutCookieIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := app.NewRouterWithConfig(store.New(db), config.SessionConfig{TTL: time.Hour, CookieSecure: false})

	rawEmail := "Public.Flow+" + randomSuffix(t) + "@Example.COM"
	normalizedEmail := strings.ToLower(strings.TrimSpace(rawEmail))
	const plainPassword = "PublicFlowPassword1"

	registerRec := performRegisterRequest(router, marshalRegisterBody(t, rawEmail, plainPassword))
	if registerRec.Code != http.StatusCreated {
		t.Fatalf("register without cookie status = %d, want 201; body=%s", registerRec.Code, registerRec.Body.String())
	}
	if got := registerRec.Header().Values("Set-Cookie"); len(got) != 0 {
		t.Fatalf("register Set-Cookie = %v, want none", got)
	}

	loginRec := performLoginRequest(router, marshalRegisterBody(t, normalizedEmail, plainPassword))
	if loginRec.Code != http.StatusOK {
		t.Fatalf("login without cookie status = %d, want 200; body=%s", loginRec.Code, loginRec.Body.String())
	}
	cookie := loginSessionCookie(t, loginRec)

	var userID int64
	if err := db.QueryRowContext(ctx, `SELECT id FROM users WHERE lower(email) = $1`, normalizedEmail).Scan(&userID); err != nil {
		t.Fatalf("query user: %v", err)
	}
	cleanupUserByID(t, db, userID)
	user := store.User{ID: userID, Email: normalizedEmail}

	sessionRec := performSessionAuthRequest(router, http.MethodGet, "/api/v1/auth/session", cookie.Value, true)
	assertSessionSuccessEnvelope(t, sessionRec, user)
}

func TestSessionStatusJSONBodyIsIgnoredIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := app.NewRouterWithConfig(store.New(db), config.SessionConfig{TTL: time.Hour, CookieSecure: false})
	owner := createSessionAuthTestUser(t, ctx, db, "session.body.owner")
	other := createSessionAuthTestUser(t, ctx, db, "session.body.other")

	token := newSessionAuthTestToken(t)
	createSessionAuthTestSession(t, ctx, db, owner.ID, token, time.Now().UTC().Add(time.Hour))

	payload, err := json.Marshal(map[string]any{
		"id":    other.ID,
		"email": other.Email,
	})
	if err != nil {
		t.Fatalf("marshal body: %v", err)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/v1/auth/session", strings.NewReader(string(payload)))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: token})
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	assertSessionSuccessEnvelope(t, rec, owner)
	assertNoInternalLeak(t, rec.Body.String(), other.Email)
}
