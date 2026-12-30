package tests

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"peo.local/app/internal/apierror"
	"peo.local/app/internal/auth"
	"peo.local/app/internal/auth/session"
	"peo.local/app/internal/httpapi"
	"peo.local/app/internal/store"
)

type sessionMiddlewareTestState struct {
	calls        int
	principal    auth.Principal
	hasPrincipal bool
}

func newProtectedSessionTestRouter(repo auth.ActiveSessionRepository, state *sessionMiddlewareTestState) http.Handler {
	r := httpapi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(auth.RequireSession(repo))
		r.Get("/protected", func(w http.ResponseWriter, req *http.Request) {
			state.calls++
			principal, ok := auth.PrincipalFromContext(req.Context())
			state.principal = principal
			state.hasPrincipal = ok
			if !ok {
				apierror.WriteError(w, req, apierror.InternalError(errors.New("principal missing from context")))
				return
			}
			httpapi.WriteSuccess(w, req, http.StatusOK, map[string]any{
				"id":        strconv.FormatInt(principal.UserID, 10),
				"sessionId": strconv.FormatInt(principal.SessionID, 10),
			})
		})
	})
	return r
}

func createSessionMiddlewareTestUser(t *testing.T, ctx context.Context, db *sql.DB) store.User {
	t.Helper()
	user, err := store.New(db).CreateUser(
		ctx,
		"session.middleware."+randomSuffix(t)+"@example.com",
		"hash-"+randomSuffix(t),
	)
	if err != nil {
		t.Fatalf("create user: %v", err)
	}
	cleanupUserByID(t, db, user.ID)
	return user
}

func createSessionMiddlewareTestSession(
	t *testing.T,
	ctx context.Context,
	db *sql.DB,
	userID int64,
	token string,
	expiresAt time.Time,
) store.Session {
	t.Helper()
	created, err := store.New(db).CreateSession(ctx, userID, session.HashToken(token), expiresAt)
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	return created
}

func performSessionMiddlewareRequest(router http.Handler, token string, includeCookie bool) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, "/protected", nil)
	if includeCookie {
		req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: token})
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func assertSessionMiddlewareUnauthorized(t *testing.T, rec *httptest.ResponseRecorder, forbidden ...string) {
	t.Helper()
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401; body=%s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	headerID := rec.Header().Get(httpapi.RequestIDHeader)
	if len(headerID) != 32 {
		t.Fatalf("X-Request-ID = %q, want 32 chars", headerID)
	}
	var envelope map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode 401 body: %v; body=%s", err, rec.Body.String())
	}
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
	if errorObject["code"] != "UNAUTHENTICATED" {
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

func TestRequireSessionRejectsInvalidSessionVariantsIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	repo := store.New(db)
	user := createSessionMiddlewareTestUser(t, ctx, db)

	now := time.Now().UTC()
	activeToken, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("GenerateToken active: %v", err)
	}
	createSessionMiddlewareTestSession(t, ctx, db, user.ID, activeToken, now.Add(time.Hour))

	revokedToken, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("GenerateToken revoked: %v", err)
	}
	revoked := createSessionMiddlewareTestSession(t, ctx, db, user.ID, revokedToken, now.Add(time.Hour))
	if _, err := db.ExecContext(ctx, `UPDATE sessions SET revoked_at = now() WHERE id = $1`, revoked.ID); err != nil {
		t.Fatalf("revoke session: %v", err)
	}

	expiredToken, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("GenerateToken expired: %v", err)
	}
	createSessionMiddlewareTestSession(t, ctx, db, user.ID, expiredToken, now.Add(-time.Minute))

	unknownToken, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("GenerateToken unknown: %v", err)
	}
	oversizedToken := strings.Repeat("a", auth.MaxSessionTokenLength+1)

	activeDigest := session.HashToken(activeToken)
	revokedDigest := session.HashToken(revokedToken)
	expiredDigest := session.HashToken(expiredToken)
	unknownDigest := session.HashToken(unknownToken)
	forbidden := []string{
		activeToken, hex.EncodeToString(activeDigest[:]),
		revokedToken, hex.EncodeToString(revokedDigest[:]),
		expiredToken, hex.EncodeToString(expiredDigest[:]),
		unknownToken, hex.EncodeToString(unknownDigest[:]),
	}

	cases := []struct {
		name  string
		apply func(*http.Request)
	}{
		{
			name:  "missing cookie",
			apply: func(*http.Request) {},
		},
		{
			name: "empty cookie",
			apply: func(req *http.Request) {
				req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: ""})
			},
		},
		{
			name: "malformed cookie header",
			apply: func(req *http.Request) {
				req.Header.Set("Cookie", `session="unterminated`)
			},
		},
		{
			name: "oversized cookie value",
			apply: func(req *http.Request) {
				req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: oversizedToken})
			},
		},
		{
			name: "unknown token",
			apply: func(req *http.Request) {
				req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: unknownToken})
			},
		},
		{
			name: "revoked session",
			apply: func(req *http.Request) {
				req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: revokedToken})
			},
		},
		{
			name: "expired session",
			apply: func(req *http.Request) {
				req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: expiredToken})
			},
		},
		{
			name: "tampered active token",
			apply: func(req *http.Request) {
				req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: activeToken + "x"})
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			state := &sessionMiddlewareTestState{}
			router := newProtectedSessionTestRouter(repo, state)
			req := httptest.NewRequest(http.MethodGet, "/protected", nil)
			tc.apply(req)
			rec := httptest.NewRecorder()

			router.ServeHTTP(rec, req)

			assertSessionMiddlewareUnauthorized(t, rec, append(forbidden, oversizedToken)...)
			if state.calls != 0 {
				t.Fatalf("protected handler calls = %d, want 0", state.calls)
			}
		})
	}
}

func TestRequireSessionAcceptsActiveSessionAndSetsPrincipalIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	repo := store.New(db)
	user := createSessionMiddlewareTestUser(t, ctx, db)

	token, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("GenerateToken: %v", err)
	}
	created := createSessionMiddlewareTestSession(t, ctx, db, user.ID, token, time.Now().UTC().Add(time.Hour))
	digest := session.HashToken(token)
	digestHex := hex.EncodeToString(digest[:])

	state := &sessionMiddlewareTestState{}
	router := newProtectedSessionTestRouter(repo, state)

	var logs bytes.Buffer
	previousOutput := log.Writer()
	log.SetOutput(&logs)
	defer log.SetOutput(previousOutput)

	rec := performSessionMiddlewareRequest(router, token, true)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	if state.calls != 1 {
		t.Fatalf("protected handler calls = %d, want 1", state.calls)
	}
	if !state.hasPrincipal {
		t.Fatal("PrincipalFromContext() missing principal")
	}
	wantPrincipal := auth.Principal{UserID: user.ID, SessionID: created.ID}
	if state.principal != wantPrincipal {
		t.Fatalf("principal = %+v, want %+v", state.principal, wantPrincipal)
	}

	headerID := rec.Header().Get(httpapi.RequestIDHeader)
	if len(headerID) != 32 {
		t.Fatalf("X-Request-ID = %q, want 32 chars", headerID)
	}
	var payload struct {
		Data map[string]any `json:"data"`
		Meta map[string]any `json:"meta"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode 200 response: %v; body=%s", err, rec.Body.String())
	}
	if len(payload.Data) != 2 ||
		payload.Data["id"] != strconv.FormatInt(user.ID, 10) ||
		payload.Data["sessionId"] != strconv.FormatInt(created.ID, 10) {
		t.Fatalf("data = %#v, want user and session ids", payload.Data)
	}
	if len(payload.Meta) != 1 || payload.Meta["requestId"] != headerID {
		t.Fatalf("meta = %#v, want requestId %q", payload.Meta, headerID)
	}

	bodyText := rec.Body.String()
	if strings.Contains(bodyText, token) || strings.Contains(bodyText, digestHex) {
		t.Fatalf("response body leaked session token material: %s", bodyText)
	}
	if logText := logs.String(); strings.Contains(logText, token) || strings.Contains(logText, digestHex) {
		t.Fatalf("logs leaked session token material: %s", logText)
	}
}

func TestRequireSessionDatabaseFailureReturns500Integration(t *testing.T) {
	_, db := newStoreTestDB(t)
	repo := store.New(db)
	state := &sessionMiddlewareTestState{}
	router := newProtectedSessionTestRouter(repo, state)

	token, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("GenerateToken: %v", err)
	}
	digest := session.HashToken(token)
	digestHex := hex.EncodeToString(digest[:])

	if err := db.Close(); err != nil {
		t.Fatalf("close database: %v", err)
	}

	var logs bytes.Buffer
	previousOutput := log.Writer()
	log.SetOutput(&logs)
	defer log.SetOutput(previousOutput)

	rec := performSessionMiddlewareRequest(router, token, true)

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500; body=%s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	headerID := rec.Header().Get(httpapi.RequestIDHeader)
	if len(headerID) != 32 {
		t.Fatalf("X-Request-ID = %q, want 32 chars", headerID)
	}
	var envelope map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode 500 body: %v; body=%s", err, rec.Body.String())
	}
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
	if state.calls != 0 {
		t.Fatalf("protected handler calls = %d, want 0", state.calls)
	}
	assertNoInternalLeak(t, rec.Body.String(), token, digestHex, "database is closed")
	if logText := logs.String(); strings.Contains(logText, token) || strings.Contains(logText, digestHex) {
		t.Fatalf("logs leaked session token material: %s", logText)
	}
}

func TestStoreFindActiveByTokenHashIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	repo := store.New(db)
	user := createSessionMiddlewareTestUser(t, ctx, db)

	token, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("GenerateToken: %v", err)
	}
	expiresAt := time.Now().UTC().Add(time.Hour)
	created, err := repo.CreateSession(ctx, user.ID, session.HashToken(token), expiresAt)
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}

	active, err := repo.FindActiveByTokenHash(ctx, session.HashToken(token), created.ExpiresAt.Add(-time.Second))
	if err != nil {
		t.Fatalf("FindActiveByTokenHash active error = %v", err)
	}
	if active.ID != created.ID || active.UserID != user.ID {
		t.Fatalf("FindActiveByTokenHash = %+v, want id=%d user_id=%d", active, created.ID, user.ID)
	}

	if _, err := repo.FindActiveByTokenHash(ctx, session.HashToken(token), created.ExpiresAt); !errors.Is(err, store.ErrSessionNotFound) {
		t.Fatalf("FindActiveByTokenHash at expiry error = %v, want ErrSessionNotFound", err)
	}
	if _, err := repo.FindActiveByTokenHash(ctx, session.HashToken(token), created.ExpiresAt.Add(time.Second)); !errors.Is(err, store.ErrSessionNotFound) {
		t.Fatalf("FindActiveByTokenHash after expiry error = %v, want ErrSessionNotFound", err)
	}

	unknown := session.HashToken("unknown-" + token)
	if _, err := repo.FindActiveByTokenHash(ctx, unknown, time.Now().UTC()); !errors.Is(err, store.ErrSessionNotFound) {
		t.Fatalf("FindActiveByTokenHash unknown error = %v, want ErrSessionNotFound", err)
	}

	if _, err := db.ExecContext(ctx, `UPDATE sessions SET revoked_at = now() WHERE id = $1`, created.ID); err != nil {
		t.Fatalf("revoke session: %v", err)
	}
	if _, err := repo.FindActiveByTokenHash(ctx, session.HashToken(token), time.Now().UTC()); !errors.Is(err, store.ErrSessionNotFound) {
		t.Fatalf("FindActiveByTokenHash revoked error = %v, want ErrSessionNotFound", err)
	}

	storedDigest := sha256.Sum256([]byte(token))
	hashDigest := session.HashToken(token)
	if hex.EncodeToString(storedDigest[:]) != hex.EncodeToString(hashDigest[:]) {
		t.Fatal("store lookup digest does not match SHA-256 of session token")
	}
}
