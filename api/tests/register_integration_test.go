package tests

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"

	"peo.local/app/internal/apierror"
	"peo.local/app/internal/app"
	"peo.local/app/internal/auth"
	"peo.local/app/internal/auth/password"
	"peo.local/app/internal/httpapi"
	"peo.local/app/internal/store"
)

type registerRequestBody struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

func marshalRegisterBody(t *testing.T, email, rawPassword string) string {
	t.Helper()
	encoded, err := json.Marshal(registerRequestBody{Email: email, Password: rawPassword})
	if err != nil {
		t.Fatalf("marshal register body: %v", err)
	}
	return string(encoded)
}

func performRegisterRequest(router http.Handler, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/register", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func decodeRegisterJSON(t *testing.T, body []byte) map[string]any {
	t.Helper()
	var decoded map[string]any
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatalf("decode JSON response: %v; body=%s", err, string(body))
	}
	return decoded
}

func assertRegisterResponseHeaders(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	if got := rec.Header().Values("Set-Cookie"); len(got) != 0 {
		t.Fatalf("Set-Cookie = %v, want no cookie", got)
	}
	headerID := rec.Header().Get(httpapi.RequestIDHeader)
	if len(headerID) != 32 {
		t.Fatalf("X-Request-ID = %q, want 32 chars", headerID)
	}
	return headerID
}

func assertRegisterErrorResponse(t *testing.T, rec *httptest.ResponseRecorder, wantStatus int, wantCode string) {
	t.Helper()
	if rec.Code != wantStatus {
		t.Fatalf("status = %d, want %d; body=%s", rec.Code, wantStatus, rec.Body.String())
	}
	headerID := assertRegisterResponseHeaders(t, rec)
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
}

func assertNoInternalLeak(t *testing.T, body string, secrets ...string) {
	t.Helper()
	for _, forbidden := range append([]string{"SELECT ", "INSERT ", "SQLSTATE", "stack trace", "goroutine", "$argon2id$"}, secrets...) {
		if forbidden != "" && strings.Contains(body, forbidden) {
			t.Fatalf("response body leaked %q: %s", forbidden, body)
		}
	}
}

func TestRegisterSuccessCreatesArgon2idUserWithoutSessionIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := app.NewRouter(store.New(db))

	rawEmail := "  Register.Success+" + randomSuffix(t) + "@Example.COM \t"
	normalizedEmail := strings.ToLower(strings.TrimSpace(rawEmail))
	const plainPassword = "CorrectHorsePassword1"

	rec := performRegisterRequest(router, marshalRegisterBody(t, rawEmail, plainPassword))

	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201; body=%s", rec.Code, rec.Body.String())
	}
	headerID := assertRegisterResponseHeaders(t, rec)
	bodyText := rec.Body.String()
	assertNoInternalLeak(t, bodyText, plainPassword, rawEmail)

	envelope := decodeRegisterJSON(t, rec.Body.Bytes())
	if len(envelope) != 2 {
		t.Fatalf("success envelope keys = %v, want data and meta", envelope)
	}
	data, ok := envelope["data"].(map[string]any)
	if !ok {
		t.Fatalf("missing data object: %s", bodyText)
	}
	if len(data) != 2 {
		t.Fatalf("data keys = %v, want only id and email", data)
	}
	responseID, _ := data["id"].(string)
	if responseID == "" {
		t.Fatalf("data.id = %v, want non-empty string", data["id"])
	}
	if data["email"] != normalizedEmail {
		t.Fatalf("data.email = %v, want %q", data["email"], normalizedEmail)
	}
	meta, ok := envelope["meta"].(map[string]any)
	if !ok || len(meta) != 1 || meta["requestId"] != headerID {
		t.Fatalf("meta = %#v, want requestId %q", envelope["meta"], headerID)
	}

	var userID int64
	var storedEmail, storedHash string
	if err := db.QueryRowContext(ctx,
		`SELECT id, email, password_hash FROM users WHERE lower(email) = $1`,
		normalizedEmail,
	).Scan(&userID, &storedEmail, &storedHash); err != nil {
		t.Fatalf("query created user: %v", err)
	}
	cleanupUserByID(t, db, userID)
	if strconv.FormatInt(userID, 10) != responseID {
		t.Fatalf("response id = %q, database id = %d", responseID, userID)
	}
	if storedEmail != normalizedEmail {
		t.Fatalf("stored email = %q, want %q", storedEmail, normalizedEmail)
	}
	if !strings.HasPrefix(storedHash, "$argon2id$v=19$m=19456,t=2,p=1$") {
		t.Fatalf("stored password_hash = %q, want Argon2id PHC prefix", storedHash)
	}
	if strings.Contains(storedHash, plainPassword) {
		t.Fatal("stored password_hash contains the raw password")
	}
	if ok, err := password.Verify(plainPassword, storedHash); err != nil || !ok {
		t.Fatalf("stored hash does not verify password: ok=%v err=%v", ok, err)
	}
	if ok, err := password.Verify("wrong-password", storedHash); err != nil || ok {
		t.Fatalf("stored hash verified wrong password: ok=%v err=%v", ok, err)
	}

	var sessionCount int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM sessions WHERE user_id = $1`, userID).Scan(&sessionCount); err != nil {
		t.Fatalf("count sessions: %v", err)
	}
	if sessionCount != 0 {
		t.Fatalf("sessions for registered user = %d, want 0", sessionCount)
	}
}

func TestRegisterUniqueSaltForSamePasswordIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := app.NewRouter(store.New(db))
	const plainPassword = "SamePasswordForBothUsers1"

	hashes := make([]string, 0, 2)
	ids := make([]int64, 0, 2)
	for i := 0; i < 2; i++ {
		email := fmt.Sprintf("salt.user.%d.%s@example.com", i, randomSuffix(t))
		rec := performRegisterRequest(router, marshalRegisterBody(t, email, plainPassword))
		if rec.Code != http.StatusCreated {
			t.Fatalf("registration %d status = %d, want 201; body=%s", i, rec.Code, rec.Body.String())
		}
		var id int64
		var hash string
		if err := db.QueryRowContext(ctx, `SELECT id, password_hash FROM users WHERE email = $1`, email).Scan(&id, &hash); err != nil {
			t.Fatalf("query user %d: %v", i, err)
		}
		cleanupUserByID(t, db, id)
		ids = append(ids, id)
		hashes = append(hashes, hash)
		if !strings.HasPrefix(hash, "$argon2id$v=19$m=19456,t=2,p=1$") {
			t.Fatalf("user %d hash = %q, want Argon2id PHC prefix", i, hash)
		}
	}
	if hashes[0] == hashes[1] {
		t.Fatal("two registrations with the same password stored identical hashes")
	}
	firstParts := strings.Split(hashes[0], "$")
	secondParts := strings.Split(hashes[1], "$")
	if len(firstParts) != 6 || len(secondParts) != 6 {
		t.Fatalf("unexpected PHC field count: %v / %v", firstParts, secondParts)
	}
	if firstParts[4] == secondParts[4] {
		t.Fatal("two registrations with the same password reused the same salt")
	}
	for i, hash := range hashes {
		if ok, err := password.Verify(plainPassword, hash); err != nil || !ok {
			t.Fatalf("hash %d does not verify password: ok=%v err=%v", i, ok, err)
		}
	}
	if len(ids) != 2 {
		t.Fatalf("created ids = %v, want 2", ids)
	}
}

func TestRegisterPasswordBoundarySevenRejectedEightAcceptedIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := app.NewRouter(store.New(db))

	sevenEmail := "seven." + randomSuffix(t) + "@example.com"
	sevenRec := performRegisterRequest(router, marshalRegisterBody(t, sevenEmail, "1234567"))
	assertRegisterErrorResponse(t, sevenRec, http.StatusBadRequest, apierror.CodeValidationError)
	details, ok := decodeRegisterJSON(t, sevenRec.Body.Bytes())["error"].(map[string]any)["details"].(map[string]any)
	if !ok || len(details) != 1 {
		t.Fatalf("7-char password details = %#v, want one detail", details)
	}
	if message, _ := details["password"].(string); strings.TrimSpace(message) == "" {
		t.Fatalf("7-char password detail = %#v, want non-empty password message", details)
	}
	assertNoInternalLeak(t, sevenRec.Body.String(), "1234567", sevenEmail)

	var count int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM users WHERE lower(email) = $1`, sevenEmail).Scan(&count); err != nil {
		t.Fatalf("count 7-char users: %v", err)
	}
	if count != 0 {
		t.Fatalf("users created for rejected 7-char password = %d, want 0", count)
	}

	eightEmail := "eight." + randomSuffix(t) + "@example.com"
	eightRec := performRegisterRequest(router, marshalRegisterBody(t, eightEmail, "12345678"))
	if eightRec.Code != http.StatusCreated {
		t.Fatalf("8-char password status = %d, want 201; body=%s", eightRec.Code, eightRec.Body.String())
	}
	assertRegisterResponseHeaders(t, eightRec)
	var userID int64
	var storedHash string
	if err := db.QueryRowContext(ctx, `SELECT id, password_hash FROM users WHERE email = $1`, eightEmail).Scan(&userID, &storedHash); err != nil {
		t.Fatalf("query 8-char user: %v", err)
	}
	cleanupUserByID(t, db, userID)
	if ok, err := password.Verify("12345678", storedHash); err != nil || !ok {
		t.Fatalf("8-char stored hash verify = (%v, %v), want (true, nil)", ok, err)
	}
}

func TestRegisterValidationRejectsInvalidBodiesIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := app.NewRouter(store.New(db))

	var initialUsers, initialSessions int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM users`).Scan(&initialUsers); err != nil {
		t.Fatalf("count initial users: %v", err)
	}
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM sessions`).Scan(&initialSessions); err != nil {
		t.Fatalf("count initial sessions: %v", err)
	}

	unique := func(prefix string) string {
		return prefix + "." + randomSuffix(t) + "@example.com"
	}
	validEmail := unique("validation")
	const sentinelPassword = "SecretValidationPassword"

	cases := []struct {
		name string
		body string
	}{
		{name: "empty email", body: marshalRegisterBody(t, "", sentinelPassword)},
		{name: "blank email", body: marshalRegisterBody(t, "   \t", sentinelPassword)},
		{name: "invalid email", body: marshalRegisterBody(t, "not-an-email", sentinelPassword)},
		{name: "empty password", body: marshalRegisterBody(t, validEmail, "")},
		{name: "seven char password", body: marshalRegisterBody(t, validEmail, "1234567")},
		{name: "missing email field", body: `{"password":"` + sentinelPassword + `"}`},
		{name: "missing password field", body: `{"email":"` + validEmail + `"}`},
		{name: "malformed json", body: `{"email":"` + validEmail + `","password":"` + sentinelPassword + `"`},
		{name: "trailing json", body: `{"email":"` + validEmail + `","password":"` + sentinelPassword + `"} {}`},
		{name: "wrong password type", body: `{"email":"` + validEmail + `","password":12345678}`},
		{name: "wrong email type", body: `{"email":12345,"password":"` + sentinelPassword + `"}`},
		{name: "unknown field", body: `{"email":"` + validEmail + `","password":"` + sentinelPassword + `","role":"admin"}`},
		{name: "oversized body", body: `{"email":"` + validEmail + `","password":"` + strings.Repeat("x", auth.MaxJSONBodyBytes) + `"}`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := performRegisterRequest(router, tc.body)
			assertRegisterErrorResponse(t, rec, http.StatusBadRequest, apierror.CodeValidationError)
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
			assertNoInternalLeak(t, rec.Body.String(), sentinelPassword, validEmail, "not-an-email", "1234567")
		})
	}

	var finalUsers, finalSessions int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM users`).Scan(&finalUsers); err != nil {
		t.Fatalf("count final users: %v", err)
	}
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM sessions`).Scan(&finalSessions); err != nil {
		t.Fatalf("count final sessions: %v", err)
	}
	if finalUsers != initialUsers {
		t.Fatalf("users changed after rejected registrations: before=%d after=%d", initialUsers, finalUsers)
	}
	if finalSessions != initialSessions {
		t.Fatalf("sessions changed after rejected registrations: before=%d after=%d", initialSessions, finalSessions)
	}
}

func TestRegisterDuplicateEmailVariantsIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := app.NewRouter(store.New(db))

	rawEmail := "  Duplicate.User+" + randomSuffix(t) + "@Example.COM "
	normalizedEmail := strings.ToLower(strings.TrimSpace(rawEmail))
	const firstPassword = "FirstPassword123"
	const secondPassword = "SecondPassword456"

	first := performRegisterRequest(router, marshalRegisterBody(t, rawEmail, firstPassword))
	if first.Code != http.StatusCreated {
		t.Fatalf("first registration status = %d, want 201; body=%s", first.Code, first.Body.String())
	}
	assertRegisterResponseHeaders(t, first)
	var userID int64
	var originalHash string
	if err := db.QueryRowContext(ctx, `SELECT id, password_hash FROM users WHERE lower(email) = $1`, normalizedEmail).Scan(&userID, &originalHash); err != nil {
		t.Fatalf("query first user: %v", err)
	}
	cleanupUserByID(t, db, userID)

	variants := []string{
		normalizedEmail,
		"  " + strings.ToUpper(normalizedEmail) + " \t",
	}
	for _, variant := range variants {
		rec := performRegisterRequest(router, marshalRegisterBody(t, variant, secondPassword))
		assertRegisterErrorResponse(t, rec, http.StatusConflict, apierror.CodeEmailAlreadyExists)
		envelope := decodeRegisterJSON(t, rec.Body.Bytes())
		errorObject := envelope["error"].(map[string]any)
		if _, hasDetails := errorObject["details"]; hasDetails {
			t.Fatalf("409 response must not include details: %s", rec.Body.String())
		}
		assertNoInternalLeak(t, rec.Body.String(), firstPassword, secondPassword, normalizedEmail, originalHash)
	}

	var count int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM users WHERE lower(email) = $1`, normalizedEmail).Scan(&count); err != nil {
		t.Fatalf("count duplicate users: %v", err)
	}
	if count != 1 {
		t.Fatalf("users for duplicated email = %d, want 1", count)
	}
	var storedHash string
	if err := db.QueryRowContext(ctx, `SELECT password_hash FROM users WHERE id = $1`, userID).Scan(&storedHash); err != nil {
		t.Fatalf("query stored hash after duplicates: %v", err)
	}
	if storedHash != originalHash {
		t.Fatal("duplicate registration overwrote existing password hash")
	}
	var sessionCount int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM sessions WHERE user_id = $1`, userID).Scan(&sessionCount); err != nil {
		t.Fatalf("count duplicate sessions: %v", err)
	}
	if sessionCount != 0 {
		t.Fatalf("sessions after duplicate registration = %d, want 0", sessionCount)
	}
}

func TestRegisterConcurrentDuplicateIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := app.NewRouter(store.New(db))

	normalizedEmail := "concurrent." + randomSuffix(t) + "@example.com"
	bodies := []string{
		marshalRegisterBody(t, normalizedEmail, "ConcurrentPassword1"),
		marshalRegisterBody(t, "  "+strings.ToUpper(normalizedEmail)+" ", "ConcurrentPassword2"),
	}

	start := make(chan struct{})
	recorders := make([]*httptest.ResponseRecorder, len(bodies))
	var wg sync.WaitGroup
	for i, body := range bodies {
		wg.Add(1)
		go func(index int, payload string) {
			defer wg.Done()
			<-start
			recorders[index] = performRegisterRequest(router, payload)
		}(i, body)
	}
	close(start)
	wg.Wait()

	var created, conflicts int
	for i, rec := range recorders {
		if rec == nil {
			t.Fatalf("request %d produced no response", i)
		}
		switch rec.Code {
		case http.StatusCreated:
			created++
			assertRegisterResponseHeaders(t, rec)
		case http.StatusConflict:
			conflicts++
			assertRegisterErrorResponse(t, rec, http.StatusConflict, apierror.CodeEmailAlreadyExists)
		default:
			t.Fatalf("request %d status = %d, want 201 or 409; body=%s", i, rec.Code, rec.Body.String())
		}
	}
	if created != 1 || conflicts != 1 {
		t.Fatalf("concurrent results = 201:%d 409:%d, want 1/1", created, conflicts)
	}

	var userID int64
	if err := db.QueryRowContext(ctx, `SELECT id FROM users WHERE lower(email) = $1`, normalizedEmail).Scan(&userID); err != nil {
		t.Fatalf("query concurrent user: %v", err)
	}
	cleanupUserByID(t, db, userID)
	var count int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM users WHERE lower(email) = $1`, normalizedEmail).Scan(&count); err != nil {
		t.Fatalf("count concurrent users: %v", err)
	}
	if count != 1 {
		t.Fatalf("users after concurrent registration = %d, want 1", count)
	}
	var sessionCount int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM sessions WHERE user_id = $1`, userID).Scan(&sessionCount); err != nil {
		t.Fatalf("count concurrent sessions: %v", err)
	}
	if sessionCount != 0 {
		t.Fatalf("sessions after concurrent registration = %d, want 0", sessionCount)
	}
}

func TestRegisterInternalErrorReturnsGeneric500Integration(t *testing.T) {
	_, db := newStoreTestDB(t)
	router := app.NewRouter(store.New(db))
	if err := db.Close(); err != nil {
		t.Fatalf("close database: %v", err)
	}

	email := "internal." + randomSuffix(t) + "@example.com"
	const plainPassword = "InternalErrorPassword1"
	rec := performRegisterRequest(router, marshalRegisterBody(t, email, plainPassword))

	assertRegisterErrorResponse(t, rec, http.StatusInternalServerError, apierror.CodeInternalError)
	envelope := decodeRegisterJSON(t, rec.Body.Bytes())
	errorObject := envelope["error"].(map[string]any)
	if errorObject["message"] != apierror.MessageInternalError {
		t.Fatalf("500 message = %v, want generic %q", errorObject["message"], apierror.MessageInternalError)
	}
	if _, hasDetails := errorObject["details"]; hasDetails {
		t.Fatalf("500 response must not include details: %s", rec.Body.String())
	}
	assertNoInternalLeak(t, rec.Body.String(), plainPassword, email, "database is closed")
}
