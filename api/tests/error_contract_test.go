package tests

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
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

type errorContractSnapshot struct {
	StatusCode int
	Code       string
	Message    string
	Details    map[string]string
	Normalized string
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
	headerID := rec.Header().Get(httpapiRequestIDHeader)
	if len(headerID) != 32 {
		t.Fatalf("X-Request-ID = %q, want 32 chars", headerID)
	}

	rawBody := rec.Body.String()
	lowerBody := strings.ToLower(rawBody)
	for _, marker := range []string{
		"<html", "<!doctype", "<body", "goroutine", "stack trace", "sqlstate",
		"select ", "insert ", "update ", "delete ", " from ", "/workspace",
		"api/internal", ".go:",
	} {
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
	for key := range errorObject {
		switch key {
		case "code", "message", "details", "requestId":
		default:
			t.Fatalf("unexpected error key %q: %s", key, rawBody)
		}
	}
	code, _ := errorObject["code"].(string)
	message, _ := errorObject["message"].(string)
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
			details[field] = message
		}
	} else if hasDetails {
		t.Fatalf("%d error must not include details: %s", wantStatus, rawBody)
	}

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
		Normalized: string(normalizedBytes),
	}
}

const httpapiRequestIDHeader = apierror.RequestIDHeader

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
		t.Fatalf("register status = %d, want 201; body=%s", rec.Code, rec.Body.String())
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
		t.Fatalf("login status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	cookies := rec.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != auth.SessionCookieName {
		t.Fatalf("login cookies = %#v, want one session cookie", cookies)
	}
	return cookies[0]
}

func contractCreateNote(t *testing.T, router http.Handler, cookie *http.Cookie, title, content string) string {
	t.Helper()
	body := fmt.Sprintf(`{"title":%q,"content":%q}`, title, content)
	rec := errorContractRequest(router, http.MethodPost, "/api/v1/notes", body, "application/json", cookie)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create note status = %d, want 201; body=%s", rec.Code, rec.Body.String())
	}
	var envelope struct {
		Data struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode create note response: %v; body=%s", err, rec.Body.String())
	}
	if envelope.Data.ID == "" {
		t.Fatalf("create note response missing id: %s", rec.Body.String())
	}
	return envelope.Data.ID
}

func TestErrorContractMatrixIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := app.NewRouterWithConfig(
		store.New(db),
		config.SessionConfig{TTL: time.Hour, CookieSecure: false},
		notes.NewPostgresStore(db),
	)

	runID := randomSuffix(t)
	emailA := fmt.Sprintf("contract.a.%s@example.com", runID)
	emailB := fmt.Sprintf("contract.b.%s@example.com", runID)
	const password = "ContractPassword1"
	contractRegister(t, router, emailA, password)
	contractRegister(t, router, emailB, password)

	// 409: duplicate email case-insensitive with surrounding whitespace.
	dupRec := errorContractRequest(
		router,
		http.MethodPost,
		"/api/v1/auth/register",
		fmt.Sprintf(`{"email":%q,"password":%q}`, "  "+strings.ToUpper(emailA)+" ", "AnotherPassword1"),
		"application/json",
	)
	assertErrorContract(
		t,
		dupRec,
		http.StatusConflict,
		apierror.CodeEmailAlreadyExists,
		apierror.MessageEmailAlreadyExists,
		false,
		emailA, "AnotherPassword1", "users_email_lower_uidx", "duplicate key",
	)

	// 400: validation details are a safe string map and never echo input.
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

	// 400: wrong Content-Type, empty body, and malformed JSON on JSON endpoints.
	contentTypeRec := errorContractRequest(
		router,
		http.MethodPost,
		"/api/v1/auth/register",
		`{"email":"user@example.com","password":"ContractPassword1"}`,
		"text/plain",
	)
	contentTypeSnapshot := assertErrorContract(
		t,
		contentTypeRec,
		http.StatusBadRequest,
		apierror.CodeValidationError,
		apierror.MessageValidationError,
		true,
		"ContractPassword1",
	)
	if strings.TrimSpace(contentTypeSnapshot.Details[apierror.FieldContentType]) == "" {
		t.Fatalf("content-type details = %#v, want key contentType", contentTypeSnapshot.Details)
	}
	emptyBodyRec := errorContractRequest(router, http.MethodPost, "/api/v1/auth/login", "", "application/json")
	emptyBodySnapshot := assertErrorContract(
		t,
		emptyBodyRec,
		http.StatusBadRequest,
		apierror.CodeValidationError,
		apierror.MessageValidationError,
		true,
	)
	if strings.TrimSpace(emptyBodySnapshot.Details[apierror.FieldBody]) == "" {
		t.Fatalf("empty body details = %#v, want key body", emptyBodySnapshot.Details)
	}
	cookieA := contractLogin(t, router, emailA, password)
	cookieB := contractLogin(t, router, emailB, password)

	malformedRec := errorContractRequest(router, http.MethodPost, "/api/v1/notes", `{"title":`, "application/json", cookieA)
	malformedSnapshot := assertErrorContract(
		t,
		malformedRec,
		http.StatusBadRequest,
		apierror.CodeValidationError,
		apierror.MessageValidationError,
		true,
	)
	if strings.TrimSpace(malformedSnapshot.Details[apierror.FieldBody]) == "" {
		t.Fatalf("malformed body details = %#v, want key body", malformedSnapshot.Details)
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

	// Create one note per user; grab B's note id for IDOR comparisons.
	noteAID := contractCreateNote(t, router, cookieA, "Judul A "+runID, "Rahasia Isi A "+runID)
	noteBID := contractCreateNote(t, router, cookieB, "Judul B "+runID, "Rahasia Isi B "+runID)

	// 400 for note payload validation and q validation.
	noteValidationRec := errorContractRequest(
		router,
		http.MethodPost,
		"/api/v1/notes",
		`{"title":"   ","content":"secret-content"}`,
		"application/json",
		cookieA,
	)
	noteValidation := assertErrorContract(
		t,
		noteValidationRec,
		http.StatusBadRequest,
		apierror.CodeValidationError,
		apierror.MessageValidationError,
		true,
		"secret-content",
	)
	if strings.TrimSpace(noteValidation.Details[notes.FieldTitle]) == "" {
		t.Fatalf("note validation details = %#v, want title", noteValidation.Details)
	}
	for _, target := range []string{
		"/api/v1/notes?" + url.Values{"q": {strings.Repeat("a", 101)}}.Encode(),
		"/api/v1/notes?q=%FF",
	} {
		rec := errorContractRequest(router, http.MethodGet, target, "", "", cookieA)
		snapshot := assertErrorContract(
			t,
			rec,
			http.StatusBadRequest,
			apierror.CodeValidationError,
			apierror.MessageValidationError,
			true,
		)
		if strings.TrimSpace(snapshot.Details[notes.FieldQuery]) == "" {
			t.Fatalf("search validation details = %#v, want q", snapshot.Details)
		}
	}

	// 401 UNAUTHENTICATED: missing, unknown, expired, and logged-out sessions
	// produce the identical normalized envelope on every protected endpoint.
	var userAID int64
	if err := db.QueryRowContext(ctx, `SELECT id FROM users WHERE email = $1`, emailA).Scan(&userAID); err != nil {
		t.Fatalf("query user A id: %v", err)
	}
	expiredToken, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("generate expired token: %v", err)
	}
	if _, err := store.New(db).CreateSession(
		ctx,
		userAID,
		session.HashToken(expiredToken),
		time.Now().UTC().Add(-time.Minute),
	); err != nil {
		t.Fatalf("create expired session: %v", err)
	}
	unknownToken, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("generate unknown token: %v", err)
	}

	logoutRec := errorContractRequest(router, http.MethodPost, "/api/v1/auth/logout", "", "", cookieA)
	if logoutRec.Code != http.StatusNoContent {
		t.Fatalf("logout status = %d, want 204; body=%s", logoutRec.Code, logoutRec.Body.String())
	}

	authVariants := []struct {
		name    string
		cookies []*http.Cookie
	}{
		{name: "missing cookie"},
		{name: "unknown token", cookies: []*http.Cookie{{Name: auth.SessionCookieName, Value: unknownToken}}},
		{name: "expired token", cookies: []*http.Cookie{{Name: auth.SessionCookieName, Value: expiredToken}}},
		{name: "logged out token", cookies: []*http.Cookie{cookieA}},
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
					"Rahasia Isi A", "Rahasia Isi B", unknownToken, expiredToken,
				)
				if baseline401 == "" {
					baseline401 = snapshot.Normalized
				} else if snapshot.Normalized != baseline401 {
					t.Fatalf("401 envelope differs: got %s want %s", snapshot.Normalized, baseline401)
				}
			})
		}
	}

	// Login again for A and B because A's cookie was logged out.
	cookieA = contractLogin(t, router, emailA, password)
	cookieB = contractLogin(t, router, emailB, password)

	// 400 for malformed note ids across GET, PUT, PATCH, and DELETE.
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
			if strings.TrimSpace(snapshot.Details[notes.FieldID]) == "" {
				t.Fatalf("invalid id details = %#v, want id", snapshot.Details)
			}
		}
	}

	// 404 NOT_FOUND: missing valid id and another user's note are identical
	// (ignoring requestId), with no note data and no details.
	missingID := "999999999"
	var baseline404 string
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
					"Judul B", "Rahasia Isi B", strconv.Quote(noteBID), strconv.Quote(missingID), "attack",
				)
				if baseline404 == "" {
					baseline404 = snapshot.Normalized
				} else if snapshot.Normalized != baseline404 {
					t.Fatalf("404 envelope differs: got %s want %s", snapshot.Normalized, baseline404)
				}
			})
		}
	}

	// Unknown /api/v1 route returns the standard JSON 404 envelope.
	unknownRoute := errorContractRequest(router, http.MethodGet, "/api/v1/unknown-route", "", "")
	assertErrorContract(
		t,
		unknownRoute,
		http.StatusNotFound,
		apierror.CodeNotFound,
		apierror.MessageNotFound,
		false,
	)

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

	// The owner's note still exists untouched.
	detailRec := errorContractRequest(router, http.MethodGet, "/api/v1/notes/"+noteAID, "", "", cookieA)
	if detailRec.Code != http.StatusOK {
		t.Fatalf("owner detail after rejected requests status = %d, want 200; body=%s", detailRec.Code, detailRec.Body.String())
	}
	if !strings.Contains(detailRec.Body.String(), "Judul A "+runID) {
		t.Fatalf("owner detail missing expected title: %s", detailRec.Body.String())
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
	const password = "ContractPassword1"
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
