package tests

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"peo.local/app/internal/apierror"
	"peo.local/app/internal/app"
	"peo.local/app/internal/auth"
	"peo.local/app/internal/auth/session"
	"peo.local/app/internal/config"
	"peo.local/app/internal/notes"
	"peo.local/app/internal/store"
)

// This file is the centralized endpoint x status contract test matrix for the
// 400/401/404/409 error envelope. Test names, Story acceptance mapping, and the
// list of earlier Epic/st-01/st-02 scenarios intentionally not duplicated are
// documented in docs/technical-design/error-contract-tests.md.

// errorContractAllowedDetailKeys is the complete set of safe 400 details keys
// allowed by docs/api/openapi.yaml and the Technical Design.
var errorContractAllowedDetailKeys = map[string]struct{}{
	"email":       {},
	"password":    {},
	"title":       {},
	"content":     {},
	"q":           {},
	"id":          {},
	"body":        {},
	"contentType": {},
}

// errorContractForbiddenMarkers covers HTML fallbacks, Go runtime details, SQL
// and PostgreSQL diagnostics, source paths, panic/raw error text, and internal
// network addresses that must never appear in a client error body.
var errorContractForbiddenMarkers = []string{
	"<html", "<!doctype", "<body",
	"goroutine", "stack trace", "panic", "runtime error",
	"sqlstate", "pq:", "sql:",
	"select ", "insert ", "update ", "delete ", " from ", " where ", " join ",
	"relation ", "column ",
	"postgres", "postgresql",
	"/workspace", "api/internal", ".go:",
	"127.0.0.1", "localhost", "0.0.0.0", "[::1]", ":5432", ":8080",
	"postgres://", "postgresql://",
	"connection refused", "dial tcp", "no such host", "i/o timeout",
	"context deadline exceeded", "invalid memory address", "nil pointer",
	"json: cannot unmarshal", "unexpected end of json input",
	"database is closed",
}

type errorContractSnapshot struct {
	StatusCode int
	Code       string
	Message    string
	Details    map[string]string
	Keys       []string
	Structure  string
	Normalized string
}

type errorContractObservation struct {
	Label    string
	Snapshot errorContractSnapshot
}

func errorContractRequest(
	router http.Handler,
	method, target, body, contentType string,
	cookies ...*http.Cookie,
) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	for _, cookie := range cookies {
		req.AddCookie(cookie)
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func assertErrorContract(
	t *testing.T,
	rec *httptest.ResponseRecorder,
	wantStatus int,
	wantCode, wantMessage string,
	wantDetails bool,
	forbidden ...string,
) errorContractSnapshot {
	t.Helper()
	if rec.Code != wantStatus {
		t.Fatalf("status = %d, want %d; body=%s", rec.Code, wantStatus, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json; body=%s", got, rec.Body.String())
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store; body=%s", got, rec.Body.String())
	}
	headerID := rec.Header().Get(httpapiRequestIDHeader)
	if len(headerID) != 32 {
		t.Fatalf("X-Request-ID = %q, want 32 chars", headerID)
	}

	rawBody := rec.Body.String()
	if strings.TrimSpace(rawBody) == "" {
		t.Fatalf("error body is empty for status %d", wantStatus)
	}
	lowerBody := strings.ToLower(rawBody)
	for _, marker := range errorContractForbiddenMarkers {
		if strings.Contains(lowerBody, marker) {
			t.Fatalf("error body leaked internal marker %q: %s", marker, rawBody)
		}
	}
	for _, value := range forbidden {
		if value != "" && strings.Contains(rawBody, value) {
			t.Fatalf("error body leaked forbidden value %q: %s", value, rawBody)
		}
	}

	var top map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &top); err != nil {
		t.Fatalf("decode error envelope: %v; body=%s", err, rawBody)
	}
	if len(top) != 1 {
		t.Fatalf("top-level keys = %v, want exactly error; body=%s", top, rawBody)
	}
	rawError, ok := top["error"]
	if !ok {
		t.Fatalf("missing top-level error key: %s", rawBody)
	}
	errorObject, ok := rawError.(map[string]any)
	if !ok {
		t.Fatalf("error = %#v, want object", rawError)
	}
	errorKeys := make([]string, 0, len(errorObject))
	for key := range errorObject {
		switch key {
		case "code", "message", "details", "requestId":
			errorKeys = append(errorKeys, key)
		default:
			t.Fatalf("unexpected error key %q: %s", key, rawBody)
		}
	}
	sort.Strings(errorKeys)

	code, _ := errorObject["code"].(string)
	message, _ := errorObject["message"].(string)
	if strings.TrimSpace(code) == "" || strings.TrimSpace(message) == "" {
		t.Fatalf("error.code/message must be non-empty: %s", rawBody)
	}
	if code != wantCode {
		t.Fatalf("error.code = %q, want %q; body=%s", code, wantCode, rawBody)
	}
	if message != wantMessage {
		t.Fatalf("error.message = %q, want %q; body=%s", message, wantMessage, rawBody)
	}
	if errorObject["requestId"] != headerID {
		t.Fatalf("error.requestId = %v, want header %q", errorObject["requestId"], headerID)
	}

	details := map[string]string{}
	rawDetails, hasDetails := errorObject["details"]
	if wantDetails {
		if !hasDetails {
			t.Fatalf("%d error must include details: %s", wantStatus, rawBody)
		}
		detailMap, ok := rawDetails.(map[string]any)
		if !ok || len(detailMap) == 0 {
			t.Fatalf("details = %#v, want non-empty object", rawDetails)
		}
		for field, rawMessage := range detailMap {
			message, ok := rawMessage.(string)
			if !ok || strings.TrimSpace(field) == "" || strings.TrimSpace(message) == "" {
				t.Fatalf("detail = (%q, %#v), want non-empty string message", field, rawMessage)
			}
			if _, allowed := errorContractAllowedDetailKeys[field]; !allowed {
				t.Fatalf("unexpected details key %q: %s", field, rawBody)
			}
			details[field] = message
		}
	} else if hasDetails {
		t.Fatalf("%d error must not include details: %s", wantStatus, rawBody)
	}

	structureParts := make([]string, 0, len(errorKeys))
	for _, key := range errorKeys {
		switch key {
		case "code", "message", "requestId":
			structureParts = append(structureParts, key+":string")
		case "details":
			structureParts = append(structureParts, key+":object<string,string>")
		}
	}
	structure := "error{" + strings.Join(structureParts, ",") + "}"

	normalizedObject := make(map[string]any, len(errorObject))
	for key, value := range errorObject {
		if key == "requestId" {
			continue
		}
		normalizedObject[key] = value
	}
	normalizedBytes, err := json.Marshal(normalizedObject)
	if err != nil {
		t.Fatalf("marshal normalized error: %v", err)
	}
	return errorContractSnapshot{
		StatusCode: rec.Code,
		Code:       code,
		Message:    message,
		Details:    details,
		Keys:       errorKeys,
		Structure:  structure,
		Normalized: string(normalizedBytes),
	}
}

func assertValidationStructuresConsistent(t *testing.T, observations []errorContractObservation) {
	t.Helper()
	if len(observations) == 0 {
		t.Fatal("no 400 validation observations recorded")
	}
	baseline := observations[0]
	if !strings.Contains(baseline.Snapshot.Structure, "details:object<string,string>") {
		t.Fatalf("%s structure = %q, want object<string,string> details", baseline.Label, baseline.Snapshot.Structure)
	}
	for _, observation := range observations[1:] {
		if observation.Snapshot.Structure != baseline.Snapshot.Structure {
			t.Fatalf(
				"400 details structure differs between %s (%s) and %s (%s)",
				baseline.Label,
				baseline.Snapshot.Structure,
				observation.Label,
				observation.Snapshot.Structure,
			)
		}
	}
}

const httpapiRequestIDHeader = apierror.RequestIDHeader

// contractTestCredential builds a unique per-run test credential so the test
// source does not contain a static secret-like literal.
func contractTestCredential(runID string) string {
	return "Tmp-" + runID + "-Aa1"
}

func contractRegister(t *testing.T, router http.Handler, email, password string) {
	t.Helper()
	rec := errorContractRequest(
		router,
		http.MethodPost,
		"/api/v1/auth/register",
		fmt.Sprintf(`{"email":%q,"password":%q}`, email, password),
		"application/json",
	)
	if rec.Code != http.StatusCreated {
		t.Fatalf("register fixture status = %d, want 201; body=%s", rec.Code, rec.Body.String())
	}
}

func contractLogin(t *testing.T, router http.Handler, email, password string) *http.Cookie {
	t.Helper()
	rec := errorContractRequest(
		router,
		http.MethodPost,
		"/api/v1/auth/login",
		fmt.Sprintf(`{"email":%q,"password":%q}`, email, password),
		"application/json",
	)
	if rec.Code != http.StatusOK {
		t.Fatalf("login fixture status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	cookies := rec.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != auth.SessionCookieName {
		t.Fatalf("login fixture cookies = %#v, want one session cookie", cookies)
	}
	return cookies[0]
}

func contractCreateNote(t *testing.T, router http.Handler, cookie *http.Cookie, title, content string) string {
	t.Helper()
	body := fmt.Sprintf(`{"title":%q,"content":%q}`, title, content)
	rec := errorContractRequest(router, http.MethodPost, "/api/v1/notes", body, "application/json", cookie)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create note fixture status = %d, want 201; body=%s", rec.Code, rec.Body.String())
	}
	var envelope struct {
		Data struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode create note fixture response: %v; body=%s", err, rec.Body.String())
	}
	if envelope.Data.ID == "" {
		t.Fatalf("create note fixture response missing id: %s", rec.Body.String())
	}
	return envelope.Data.ID
}

func TestErrorContractMatrixIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	dataStore := store.New(db)
	router := app.NewRouterWithConfig(
		dataStore,
		config.SessionConfig{TTL: time.Hour, CookieSecure: false},
		notes.NewPostgresStore(db),
	)

	runID := randomSuffix(t)
	emailA := fmt.Sprintf("contract.a.%s@example.com", runID)
	emailB := fmt.Sprintf("contract.b.%s@example.com", runID)
	password := contractTestCredential(runID)
	contractRegister(t, router, emailA, password)
	contractRegister(t, router, emailB, password)

	var validation400 []errorContractObservation
	recordValidation := func(label string, snapshot errorContractSnapshot) {
		validation400 = append(validation400, errorContractObservation{Label: label, Snapshot: snapshot})
	}

	// 409 EMAIL_ALREADY_EXISTS: duplicate attempts with slightly different
	// casing/whitespace produce the same normalized envelope (code, message,
	// key set, no details) with only requestId differing.
	var baseline409 string
	var baseline409Keys string
	for _, tc := range []struct {
		name  string
		email string
	}{
		{name: "already normalized", email: emailA},
		{name: "uppercase with surrounding whitespace", email: "  " + strings.ToUpper(emailA) + " "},
		{name: "uppercase other user's email", email: strings.ToUpper(emailB)},
	} {
		rec := errorContractRequest(
			router,
			http.MethodPost,
			"/api/v1/auth/register",
			fmt.Sprintf(`{"email":%q,"password":"AnotherPassword1"}`, tc.email),
			"application/json",
		)
		snapshot := assertErrorContract(
			t,
			rec,
			http.StatusConflict,
			apierror.CodeEmailAlreadyExists,
			apierror.MessageEmailAlreadyExists,
			false,
			emailA, strings.ToUpper(emailA), emailB, strings.ToUpper(emailB), "AnotherPassword1",
			"users_email_lower_uidx", "duplicate key",
		)
		if baseline409 == "" {
			baseline409 = snapshot.Normalized
			baseline409Keys = strings.Join(snapshot.Keys, ",")
		} else {
			if snapshot.Normalized != baseline409 {
				t.Fatalf("409 %s envelope differs: got=%s want=%s", tc.name, snapshot.Normalized, baseline409)
			}
			if keys := strings.Join(snapshot.Keys, ","); keys != baseline409Keys {
				t.Fatalf("409 %s key set = %s, want %s", tc.name, keys, baseline409Keys)
			}
		}
	}

	// 400 VALIDATION_ERROR on registration: details are a safe string map and
	// never echo input values.
	invalidRegister := errorContractRequest(
		router,
		http.MethodPost,
		"/api/v1/auth/register",
		`{"email":"not-an-email","password":"short"}`,
		"application/json",
	)
	invalidSnapshot := assertErrorContract(
		t,
		invalidRegister,
		http.StatusBadRequest,
		apierror.CodeValidationError,
		apierror.MessageValidationError,
		true,
		"not-an-email", "short",
	)
	for _, field := range []string{"email", "password"} {
		if strings.TrimSpace(invalidSnapshot.Details[field]) == "" {
			t.Fatalf("register validation details = %#v, want field %q", invalidSnapshot.Details, field)
		}
	}
	recordValidation("register invalid fields", invalidSnapshot)

	// 400 JSON decoder matrix: wrong Content-Type, empty body, and malformed
	// JSON are mapped to safe envelope errors on every JSON endpoint family.
	decodeMarker := "decode-secret-" + runID
	decodeValidBody := fmt.Sprintf(`{"email":"decode.%s@example.com","password":"ContractPassword1"}`, runID)
	noteValidBody := fmt.Sprintf(`{"title":"decode-secret-%s","content":"decode-secret-%s"}`, runID, runID)
	for _, tc := range []struct {
		name          string
		method        string
		target        string
		body          string
		contentType   string
		wantDetailKey string
	}{
		{"register wrong content type", http.MethodPost, "/api/v1/auth/register", decodeValidBody, "text/plain", apierror.FieldContentType},
		{"register empty body", http.MethodPost, "/api/v1/auth/register", "", "application/json", apierror.FieldBody},
		{"register malformed json", http.MethodPost, "/api/v1/auth/register", `{"email":`, "application/json", apierror.FieldBody},
		{"login wrong content type", http.MethodPost, "/api/v1/auth/login", decodeValidBody, "text/plain", apierror.FieldContentType},
		{"login empty body", http.MethodPost, "/api/v1/auth/login", "", "application/json", apierror.FieldBody},
		{"login malformed json", http.MethodPost, "/api/v1/auth/login", `{"email":`, "application/json", apierror.FieldBody},
	} {
		rec := errorContractRequest(router, tc.method, tc.target, tc.body, tc.contentType)
		snapshot := assertErrorContract(
			t,
			rec,
			http.StatusBadRequest,
			apierror.CodeValidationError,
			apierror.MessageValidationError,
			true,
			decodeMarker, "ContractPassword1", "decode."+runID,
		)
		if strings.TrimSpace(snapshot.Details[tc.wantDetailKey]) == "" {
			t.Fatalf("%s details = %#v, want key %q", tc.name, snapshot.Details, tc.wantDetailKey)
		}
		recordValidation(tc.name, snapshot)
	}

	// 401 INVALID_CREDENTIALS: unknown email and wrong password are identical.
	wrongPasswordRec := errorContractRequest(
		router,
		http.MethodPost,
		"/api/v1/auth/login",
		fmt.Sprintf(`{"email":%q,"password":"WrongPassword123"}`, emailA),
		"application/json",
	)
	wrongPassword := assertErrorContract(
		t,
		wrongPasswordRec,
		http.StatusUnauthorized,
		apierror.CodeInvalidCredentials,
		apierror.MessageInvalidCredentials,
		false,
		emailA, "WrongPassword123",
	)
	unknownEmailRec := errorContractRequest(
		router,
		http.MethodPost,
		"/api/v1/auth/login",
		fmt.Sprintf(`{"email":"missing.%s@example.com","password":%q}`, runID, password),
		"application/json",
	)
	unknownEmail := assertErrorContract(
		t,
		unknownEmailRec,
		http.StatusUnauthorized,
		apierror.CodeInvalidCredentials,
		apierror.MessageInvalidCredentials,
		false,
		password,
	)
	if wrongPassword.Normalized != unknownEmail.Normalized {
		t.Fatalf("invalid credential responses differ: wrong=%s unknown=%s", wrongPassword.Normalized, unknownEmail.Normalized)
	}
	if strings.Join(wrongPassword.Keys, ",") != strings.Join(unknownEmail.Keys, ",") {
		t.Fatalf("invalid credential key sets differ: wrong=%v unknown=%v", wrongPassword.Keys, unknownEmail.Keys)
	}

	// Minimal fixture setup: login and create one note per user so protected
	// endpoints have a real note id. Success envelopes are not under test here.
	cookieA := contractLogin(t, router, emailA, password)
	cookieB := contractLogin(t, router, emailB, password)
	noteAID := contractCreateNote(t, router, cookieA, "Judul A "+runID, "Rahasia Isi A "+runID)
	noteBID := contractCreateNote(t, router, cookieB, "Judul B "+runID, "Rahasia Isi B "+runID)

	// 400 JSON decoder matrix on create and update note endpoints.
	for _, tc := range []struct {
		name          string
		method        string
		target        string
		body          string
		contentType   string
		wantDetailKey string
	}{
		{"create note wrong content type", http.MethodPost, "/api/v1/notes", noteValidBody, "text/plain", apierror.FieldContentType},
		{"create note empty body", http.MethodPost, "/api/v1/notes", "", "application/json", apierror.FieldBody},
		{"create note malformed json", http.MethodPost, "/api/v1/notes", `{"title":`, "application/json", apierror.FieldBody},
		{"update note PUT wrong content type", http.MethodPut, "/api/v1/notes/" + noteAID, noteValidBody, "text/plain", apierror.FieldContentType},
		{"update note PUT empty body", http.MethodPut, "/api/v1/notes/" + noteAID, "", "application/json", apierror.FieldBody},
		{"update note PATCH malformed json", http.MethodPatch, "/api/v1/notes/" + noteAID, `{`, "application/json", apierror.FieldBody},
	} {
		rec := errorContractRequest(router, tc.method, tc.target, tc.body, tc.contentType, cookieA)
		snapshot := assertErrorContract(
			t,
			rec,
			http.StatusBadRequest,
			apierror.CodeValidationError,
			apierror.MessageValidationError,
			true,
			decodeMarker,
		)
		if strings.TrimSpace(snapshot.Details[tc.wantDetailKey]) == "" {
			t.Fatalf("%s details = %#v, want key %q", tc.name, snapshot.Details, tc.wantDetailKey)
		}
		recordValidation(tc.name, snapshot)
	}

	// 400 for create and update note payload validation, including both PUT
	// and PATCH. Invalid payloads never touch persistence.
	for _, tc := range []struct {
		name      string
		body      string
		wantField string
	}{
		{"create blank title", `{"title":"   ","content":"secret-content"}`, notes.FieldTitle},
		{"create missing content", `{"title":"Judul valid"}`, notes.FieldContent},
		{"create nul content", `{"title":"Judul valid","content":"RAHASIA-CREATE\u0000"}`, notes.FieldContent},
	} {
		rec := errorContractRequest(router, http.MethodPost, "/api/v1/notes", tc.body, "application/json", cookieA)
		snapshot := assertErrorContract(
			t,
			rec,
			http.StatusBadRequest,
			apierror.CodeValidationError,
			apierror.MessageValidationError,
			true,
			"secret-content", "RAHASIA-CREATE",
		)
		if strings.TrimSpace(snapshot.Details[tc.wantField]) == "" {
			t.Fatalf("%s details = %#v, want key %q", tc.name, snapshot.Details, tc.wantField)
		}
		recordValidation(tc.name, snapshot)
	}
	for _, method := range []string{http.MethodPut, http.MethodPatch} {
		for _, tc := range []struct {
			name      string
			body      string
			wantField string
		}{
			{"blank title", `{"title":"   ","content":"secret-update-content"}`, notes.FieldTitle},
			{"missing content", `{"title":"Judul valid"}`, notes.FieldContent},
			{"nul content", `{"title":"Judul valid","content":"RAHASIA-UPDATE\u0000"}`, notes.FieldContent},
		} {
			name := "update " + method + " " + tc.name
			rec := errorContractRequest(router, method, "/api/v1/notes/"+noteAID, tc.body, "application/json", cookieA)
			snapshot := assertErrorContract(
				t,
				rec,
				http.StatusBadRequest,
				apierror.CodeValidationError,
				apierror.MessageValidationError,
				true,
				"secret-update-content", "RAHASIA-UPDATE",
			)
			if strings.TrimSpace(snapshot.Details[tc.wantField]) == "" {
				t.Fatalf("%s details = %#v, want key %q", name, snapshot.Details, tc.wantField)
			}
			recordValidation(name, snapshot)
		}
	}

	// 400 for invalid search q (too long, invalid UTF-8, NUL character).
	for _, tc := range []struct {
		name  string
		query string
	}{
		{name: "q longer than 100 runes", query: url.Values{"q": {strings.Repeat("a", 101)}}.Encode()},
		{name: "q invalid utf-8", query: "q=%FF"},
		{name: "q contains nul", query: "q=%00"},
	} {
		rec := errorContractRequest(router, http.MethodGet, "/api/v1/notes?"+tc.query, "", "", cookieA)
		snapshot := assertErrorContract(
			t,
			rec,
			http.StatusBadRequest,
			apierror.CodeValidationError,
			apierror.MessageValidationError,
			true,
		)
		if strings.TrimSpace(snapshot.Details[notes.FieldQuery]) == "" {
			t.Fatalf("%s details = %#v, want field q", tc.name, snapshot.Details)
		}
		recordValidation(tc.name, snapshot)
	}

	// 401 UNAUTHENTICATED: missing, unknown, expired, and logged-out (revoked)
	// sessions produce the identical normalized envelope on every protected
	// endpoint. Expired/revoked sessions are seeded directly so st-02 session
	// lifecycle scenarios are not duplicated.
	var userAID int64
	if err := db.QueryRowContext(ctx, `SELECT id FROM users WHERE email = $1`, emailA).Scan(&userAID); err != nil {
		t.Fatalf("query user A id: %v", err)
	}
	expiredToken, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("generate expired token: %v", err)
	}
	if _, err := dataStore.CreateSession(
		ctx,
		userAID,
		session.HashToken(expiredToken),
		time.Now().UTC().Add(-time.Minute),
	); err != nil {
		t.Fatalf("create expired session: %v", err)
	}
	revokedToken, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("generate revoked token: %v", err)
	}
	revokedSession, err := dataStore.CreateSession(
		ctx,
		userAID,
		session.HashToken(revokedToken),
		time.Now().UTC().Add(time.Hour),
	)
	if err != nil {
		t.Fatalf("create session to revoke: %v", err)
	}
	if err := dataStore.RevokeByIDForUser(ctx, revokedSession.ID, userAID); err != nil {
		t.Fatalf("revoke session: %v", err)
	}
	unknownToken, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("generate unknown token: %v", err)
	}

	authVariants := []struct {
		name    string
		cookies []*http.Cookie
	}{
		{name: "missing cookie"},
		{name: "unknown cookie", cookies: []*http.Cookie{{Name: auth.SessionCookieName, Value: unknownToken}}},
		{name: "expired session", cookies: []*http.Cookie{{Name: auth.SessionCookieName, Value: expiredToken}}},
		{name: "logged out session", cookies: []*http.Cookie{{Name: auth.SessionCookieName, Value: revokedToken}}},
	}
	protectedRequests := []struct {
		method string
		target string
		body   string
	}{
		{method: http.MethodGet, target: "/api/v1/auth/me"},
		{method: http.MethodGet, target: "/api/v1/auth/session"},
		{method: http.MethodPost, target: "/api/v1/auth/logout"},
		{method: http.MethodGet, target: "/api/v1/notes"},
		{method: http.MethodPost, target: "/api/v1/notes", body: `{"title":"x","content":"y"}`},
		{method: http.MethodGet, target: "/api/v1/notes/" + noteAID},
		{method: http.MethodPut, target: "/api/v1/notes/" + noteAID, body: `{"title":"x","content":"y"}`},
		{method: http.MethodPatch, target: "/api/v1/notes/" + noteAID, body: `{"title":"x","content":"y"}`},
		{method: http.MethodDelete, target: "/api/v1/notes/" + noteAID},
	}
	var baseline401 string
	var baseline401Keys string
	for _, authCase := range authVariants {
		for _, reqCase := range protectedRequests {
			t.Run("401 "+authCase.name+" "+reqCase.method+" "+reqCase.target, func(t *testing.T) {
				rec := errorContractRequest(
					router,
					reqCase.method,
					reqCase.target,
					reqCase.body,
					contentTypeIfBody(reqCase.body),
					authCase.cookies...,
				)
				snapshot := assertErrorContract(
					t,
					rec,
					http.StatusUnauthorized,
					apierror.CodeUnauthenticated,
					apierror.MessageUnauthenticated,
					false,
					"Rahasia Isi A", "Rahasia Isi B", unknownToken, expiredToken, revokedToken,
				)
				keys := strings.Join(snapshot.Keys, ",")
				if baseline401 == "" {
					baseline401 = snapshot.Normalized
					baseline401Keys = keys
				} else if snapshot.Normalized != baseline401 {
					t.Fatalf("401 envelope differs: got %s want %s", snapshot.Normalized, baseline401)
				} else if keys != baseline401Keys {
					t.Fatalf("401 key set = %s, want %s", keys, baseline401Keys)
				}
			})
		}
	}
	if baseline401 == "" {
		t.Fatal("no 401 responses compared")
	}

	// 400 for malformed note ids across GET, PUT, PATCH, and DELETE. The
	// details.id message and shape are identical for every method and id.
	var baselineInvalidID string
	for _, method := range []string{http.MethodGet, http.MethodPut, http.MethodPatch, http.MethodDelete} {
		for _, invalidID := range []string{"abc", "0", "-1", "12abc", "999999999999999999999999999999"} {
			body := ""
			if method == http.MethodPut || method == http.MethodPatch {
				body = `{"title":"x","content":"y"}`
			}
			rec := errorContractRequest(router, method, "/api/v1/notes/"+invalidID, body, contentTypeIfBody(body), cookieA)
			snapshot := assertErrorContract(
				t,
				rec,
				http.StatusBadRequest,
				apierror.CodeValidationError,
				apierror.MessageValidationError,
				true,
				"Judul A", "Rahasia Isi A", "Judul B", "Rahasia Isi B",
			)
			if len(snapshot.Details) != 1 || strings.TrimSpace(snapshot.Details[notes.FieldID]) == "" {
				t.Fatalf("%s invalid id %q details = %#v, want only non-empty id", method, invalidID, snapshot.Details)
			}
			if baselineInvalidID == "" {
				baselineInvalidID = snapshot.Details[notes.FieldID]
			} else if snapshot.Details[notes.FieldID] != baselineInvalidID {
				t.Fatalf(
					"%s invalid id %q details.id = %q, want %q",
					method,
					invalidID,
					snapshot.Details[notes.FieldID],
					baselineInvalidID,
				)
			}
			recordValidation("invalid id "+method+" "+invalidID, snapshot)
		}
	}

	// 404 NOT_FOUND: missing valid id and another user's note are identical
	// (ignoring requestId), with the same key set, no details, and no note data.
	missingID := "999999999"
	var baseline404 string
	var baseline404Keys string
	var baseline404Structure string
	for _, method := range []string{http.MethodGet, http.MethodPut, http.MethodPatch, http.MethodDelete} {
		for _, tc := range []struct {
			name   string
			target string
		}{
			{name: "missing", target: "/api/v1/notes/" + missingID},
			{name: "foreign", target: "/api/v1/notes/" + noteBID},
		} {
			t.Run("404 "+method+" "+tc.name, func(t *testing.T) {
				body := ""
				if method == http.MethodPut || method == http.MethodPatch {
					body = `{"title":"attack","content":"attack"}`
				}
				rec := errorContractRequest(router, method, tc.target, body, contentTypeIfBody(body), cookieA)
				snapshot := assertErrorContract(
					t,
					rec,
					http.StatusNotFound,
					apierror.CodeNotFound,
					apierror.MessageNotFound,
					false,
					"Judul A", "Rahasia Isi A", "Judul B", "Rahasia Isi B",
					emailA, emailB, strconv.Quote(noteAID), strconv.Quote(noteBID),
					strconv.Quote(missingID), "attack",
				)
				rawBody := rec.Body.String()
				for _, marker := range []string{`"data"`, `"details"`, `"title"`, `"content"`, `"user_id"`, `"owner"`, `"email"`} {
					if strings.Contains(rawBody, marker) {
						t.Fatalf("404 body must not contain %s: %s", marker, rawBody)
					}
				}
				keys := strings.Join(snapshot.Keys, ",")
				if baseline404 == "" {
					baseline404 = snapshot.Normalized
					baseline404Keys = keys
					baseline404Structure = snapshot.Structure
				} else {
					if snapshot.Normalized != baseline404 {
						t.Fatalf("404 envelope differs: got %s want %s", snapshot.Normalized, baseline404)
					}
					if keys != baseline404Keys {
						t.Fatalf("404 key set = %s, want %s", keys, baseline404Keys)
					}
					if snapshot.Structure != baseline404Structure {
						t.Fatalf("404 structure = %s, want %s", snapshot.Structure, baseline404Structure)
					}
				}
			})
		}
	}
	if baseline404 == "" {
		t.Fatal("no 404 responses compared")
	}

	// Unknown /api/v1 route returns the standard JSON 404 envelope.
	for _, method := range []string{http.MethodGet, http.MethodPost} {
		unknownRoute := errorContractRequest(router, method, "/api/v1/unknown-route", "", "")
		assertErrorContract(
			t,
			unknownRoute,
			http.StatusNotFound,
			apierror.CodeNotFound,
			apierror.MessageNotFound,
			false,
		)
	}

	// Unknown method on a valid route returns the standard JSON 405 envelope.
	methodNotAllowed := errorContractRequest(router, http.MethodDelete, "/api/v1/auth/login", "", "")
	assertErrorContract(
		t,
		methodNotAllowed,
		http.StatusMethodNotAllowed,
		apierror.CodeMethodNotAllowed,
		apierror.MessageMethodNotAllowed,
		false,
	)

	// Every 400 response across endpoints has the same envelope/details
	// structure: details is a non-empty object of string values only.
	assertValidationStructuresConsistent(t, validation400)

	// Post-condition: rejected requests did not alter the owner's note. This is
	// an integrity check for this matrix, not a duplicate CRUD success suite.
	detailRec := errorContractRequest(router, http.MethodGet, "/api/v1/notes/"+noteAID, "", "", cookieA)
	if detailRec.Code != http.StatusOK {
		t.Fatalf("owner detail after rejected requests status = %d, want 200; body=%s", detailRec.Code, detailRec.Body.String())
	}
	if !strings.Contains(detailRec.Body.String(), "Judul A "+runID) ||
		!strings.Contains(detailRec.Body.String(), "Rahasia Isi A "+runID) {
		t.Fatalf("owner detail missing original note data: %s", detailRec.Body.String())
	}
}

func TestErrorContractInternalErrorSanitizedIntegration(t *testing.T) {
	_, db := newStoreTestDB(t)
	router := app.NewRouterWithConfig(
		store.New(db),
		config.SessionConfig{TTL: time.Hour, CookieSecure: false},
		notes.NewPostgresStore(db),
	)
	runID := randomSuffix(t)
	email := fmt.Sprintf("contract.internal.%s@example.com", runID)
	password := contractTestCredential(runID)
	contractRegister(t, router, email, password)
	cookie := contractLogin(t, router, email, password)

	if err := db.Close(); err != nil {
		t.Fatalf("close database: %v", err)
	}

	rec := errorContractRequest(router, http.MethodGet, "/api/v1/auth/me", "", "", cookie)
	assertErrorContract(
		t,
		rec,
		http.StatusInternalServerError,
		apierror.CodeInternalError,
		apierror.MessageInternalError,
		false,
		email, password, "database is closed", "sql",
	)
}

func contentTypeIfBody(body string) string {
	if body == "" {
		return ""
	}
	return "application/json"
}
