package tests

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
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
	"peo.local/app/internal/notes"
	"peo.local/app/internal/store"
)

type notesReadNoteJSON struct {
	ID        string `json:"id"`
	UserID    string `json:"user_id"`
	Title     string `json:"title"`
	Content   string `json:"content"`
	CreatedAt string `json:"created_at"`
	UpdatedAt string `json:"updated_at"`
}

type notesReadEnvelope struct {
	Data json.RawMessage `json:"data"`
	Meta struct {
		RequestID string `json:"requestId"`
	} `json:"meta"`
}

func newNotesReadTestRouter(ctx context.Context, db *sql.DB) http.Handler {
	return app.NewRouterWithConfig(
		store.New(db),
		config.SessionConfig{TTL: time.Hour, CookieSecure: false},
		notes.NewPostgresStore(db),
	)
}

func createNotesReadTestSession(t *testing.T, ctx context.Context, db *sql.DB, userID int64, expiresAt time.Time) (string, store.Session) {
	t.Helper()
	token, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("generate session token: %v", err)
	}
	created, err := store.New(db).CreateSession(ctx, userID, session.HashToken(token), expiresAt)
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	return token, created
}

func performNotesReadRequest(router http.Handler, target, token string, includeCookie bool) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, target, nil)
	if includeCookie {
		req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: token})
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func decodeNotesReadEnvelope(t *testing.T, rec *httptest.ResponseRecorder) notesReadEnvelope {
	t.Helper()
	var envelope notesReadEnvelope
	if err := json.Unmarshal(rec.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode response: %v; body=%s", err, rec.Body.String())
	}
	return envelope
}

func assertNotesReadSuccessHeaders(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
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
	return headerID
}

func decodeNotesReadNote(t *testing.T, raw json.RawMessage) notesReadNoteJSON {
	t.Helper()
	var note notesReadNoteJSON
	if err := json.Unmarshal(raw, &note); err != nil {
		t.Fatalf("decode note: %v; raw=%s", err, string(raw))
	}
	return note
}

func assertNotesReadNotFound(t *testing.T, rec *httptest.ResponseRecorder, forbidden ...string) string {
	t.Helper()
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404; body=%s", rec.Code, rec.Body.String())
	}
	headerID := assertNotesReadSuccessHeaders(t, rec)
	envelope := decodeRegisterJSON(t, rec.Body.Bytes())
	if len(envelope) != 1 {
		t.Fatalf("404 envelope keys = %v, want only error", envelope)
	}
	errorObject, ok := envelope["error"].(map[string]any)
	if !ok {
		t.Fatalf("404 missing error object: %s", rec.Body.String())
	}
	if len(errorObject) != 3 {
		t.Fatalf("404 error keys = %v, want only code, message, requestId", errorObject)
	}
	if errorObject["code"] != apierror.CodeNotFound || errorObject["message"] != apierror.MessageNotFound {
		t.Fatalf("404 error = %#v, want %s/%s", errorObject, apierror.CodeNotFound, apierror.MessageNotFound)
	}
	if errorObject["requestId"] != headerID {
		t.Fatalf("error.requestId = %v, want %q", errorObject["requestId"], headerID)
	}
	if _, hasDetails := errorObject["details"]; hasDetails {
		t.Fatalf("404 must not include details: %s", rec.Body.String())
	}
	body := rec.Body.String()
	assertNoInternalLeak(t, body, forbidden...)
	normalized := make(map[string]any, len(errorObject))
	for key, value := range errorObject {
		if key != "requestId" {
			normalized[key] = value
		}
	}
	encoded, err := json.Marshal(normalized)
	if err != nil {
		t.Fatalf("marshal normalized 404 error: %v", err)
	}
	return string(encoded)
}

func TestNotesReadAPIListDetailAndIsolationIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := newNotesReadTestRouter(ctx, db)
	repo := notes.NewPostgresStore(db)

	owner := createNotesTestUser(t, ctx, db, "notes.read.owner")
	other := createNotesTestUser(t, ctx, db, "notes.read.other")
	ownerToken, _ := createNotesReadTestSession(t, ctx, db, owner.ID, time.Now().UTC().Add(time.Hour))
	otherToken, _ := createNotesReadTestSession(t, ctx, db, other.ID, time.Now().UTC().Add(time.Hour))

	// Empty list must be [] rather than null.
	rec := performNotesReadRequest(router, "/api/v1/notes", ownerToken, true)
	if rec.Code != http.StatusOK {
		t.Fatalf("empty list status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	headerID := assertNotesReadSuccessHeaders(t, rec)
	emptyEnvelope := decodeNotesReadEnvelope(t, rec)
	if strings.TrimSpace(string(emptyEnvelope.Data)) != "[]" {
		t.Fatalf("empty list data = %s, want []", string(emptyEnvelope.Data))
	}
	if emptyEnvelope.Meta.RequestID != headerID {
		t.Fatalf("meta.requestId = %q, header = %q", emptyEnvelope.Meta.RequestID, headerID)
	}

	ownerNote1, err := repo.Create(ctx, owner.ID, "Owner first", "owner content 1")
	if err != nil {
		t.Fatalf("create owner note 1: %v", err)
	}
	ownerNote2, err := repo.Create(ctx, owner.ID, "Owner second", "")
	if err != nil {
		t.Fatalf("create owner note 2: %v", err)
	}
	otherNote, err := repo.Create(ctx, other.ID, "Other secret", "other secret content")
	if err != nil {
		t.Fatalf("create other note: %v", err)
	}

	t1 := time.Date(2025, 2, 1, 10, 0, 0, 0, time.UTC)
	t2 := time.Date(2025, 2, 1, 12, 0, 0, 0, time.UTC)
	otherTime := time.Date(2030, 1, 1, 0, 0, 0, 0, time.UTC)
	for _, assignment := range []struct {
		id int64
		at time.Time
	}{
		{ownerNote1.ID, t1},
		{ownerNote2.ID, t2},
		{otherNote.ID, otherTime},
	} {
		if _, err := db.ExecContext(ctx, `UPDATE notes SET updated_at = $2 WHERE id = $1`, assignment.id, assignment.at); err != nil {
			t.Fatalf("pin updated_at for note %d: %v", assignment.id, err)
		}
	}

	// Verify ownership directly in PostgreSQL.
	for _, check := range []struct {
		noteID int64
		want   int64
	}{
		{ownerNote1.ID, owner.ID},
		{ownerNote2.ID, owner.ID},
		{otherNote.ID, other.ID},
	} {
		var storedUserID int64
		if err := db.QueryRowContext(ctx, `SELECT user_id FROM notes WHERE id = $1`, check.noteID).Scan(&storedUserID); err != nil {
			t.Fatalf("query notes.user_id for %d: %v", check.noteID, err)
		}
		if storedUserID != check.want {
			t.Fatalf("notes.user_id for note %d = %d, want %d", check.noteID, storedUserID, check.want)
		}
	}

	rec = performNotesReadRequest(router, "/api/v1/notes", ownerToken, true)
	if rec.Code != http.StatusOK {
		t.Fatalf("owner list status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	headerID = assertNotesReadSuccessHeaders(t, rec)
	listEnvelope := decodeNotesReadEnvelope(t, rec)
	if listEnvelope.Meta.RequestID != headerID {
		t.Fatalf("list meta.requestId = %q, header = %q", listEnvelope.Meta.RequestID, headerID)
	}
	var ownerList []notesReadNoteJSON
	if err := json.Unmarshal(listEnvelope.Data, &ownerList); err != nil {
		t.Fatalf("decode owner list: %v; data=%s", err, string(listEnvelope.Data))
	}
	if len(ownerList) != 2 {
		t.Fatalf("owner list len = %d, want 2: %s", len(ownerList), string(listEnvelope.Data))
	}
	if ownerList[0].ID != strconv.FormatInt(ownerNote2.ID, 10) || ownerList[1].ID != strconv.FormatInt(ownerNote1.ID, 10) {
		t.Fatalf("owner list order = [%s, %s], want [%d, %d]", ownerList[0].ID, ownerList[1].ID, ownerNote2.ID, ownerNote1.ID)
	}
	for _, item := range ownerList {
		if item.UserID != strconv.FormatInt(owner.ID, 10) {
			t.Fatalf("owner list user_id = %q, want %d", item.UserID, owner.ID)
		}
		if item.Title == "Other secret" || item.Content == "other secret content" {
			t.Fatalf("owner list leaked another user's note: %+v", item)
		}
		if _, err := time.Parse(time.RFC3339Nano, item.CreatedAt); err != nil {
			t.Fatalf("created_at %q is not RFC3339: %v", item.CreatedAt, err)
		}
		if _, err := time.Parse(time.RFC3339Nano, item.UpdatedAt); err != nil {
			t.Fatalf("updated_at %q is not RFC3339: %v", item.UpdatedAt, err)
		}
	}
	if ownerList[0].Title != "Owner second" || ownerList[0].Content != "" {
		t.Fatalf("first owner note = %+v", ownerList[0])
	}
	if ownerList[1].Title != "Owner first" || ownerList[1].Content != "owner content 1" {
		t.Fatalf("second owner note = %+v", ownerList[1])
	}

	// The other user sees only their own note.
	rec = performNotesReadRequest(router, "/api/v1/notes", otherToken, true)
	if rec.Code != http.StatusOK {
		t.Fatalf("other list status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	otherListEnvelope := decodeNotesReadEnvelope(t, rec)
	var otherList []notesReadNoteJSON
	if err := json.Unmarshal(otherListEnvelope.Data, &otherList); err != nil {
		t.Fatalf("decode other list: %v", err)
	}
	if len(otherList) != 1 || otherList[0].ID != strconv.FormatInt(otherNote.ID, 10) || otherList[0].UserID != strconv.FormatInt(other.ID, 10) {
		t.Fatalf("other list = %+v, want only note %d owned by %d", otherList, otherNote.ID, other.ID)
	}

	// Detail for the owner succeeds and matches persisted data.
	rec = performNotesReadRequest(router, fmt.Sprintf("/api/v1/notes/%d", ownerNote1.ID), ownerToken, true)
	if rec.Code != http.StatusOK {
		t.Fatalf("owner detail status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	headerID = assertNotesReadSuccessHeaders(t, rec)
	detailEnvelope := decodeNotesReadEnvelope(t, rec)
	if detailEnvelope.Meta.RequestID != headerID {
		t.Fatalf("detail meta.requestId = %q, header = %q", detailEnvelope.Meta.RequestID, headerID)
	}
	detail := decodeNotesReadNote(t, detailEnvelope.Data)
	if detail.ID != strconv.FormatInt(ownerNote1.ID, 10) ||
		detail.UserID != strconv.FormatInt(owner.ID, 10) ||
		detail.Title != "Owner first" ||
		detail.Content != "owner content 1" {
		t.Fatalf("owner detail = %+v", detail)
	}
	createdAt, err := time.Parse(time.RFC3339Nano, detail.CreatedAt)
	if err != nil {
		t.Fatalf("parse detail created_at: %v", err)
	}
	updatedAt, err := time.Parse(time.RFC3339Nano, detail.UpdatedAt)
	if err != nil {
		t.Fatalf("parse detail updated_at: %v", err)
	}
	if !createdAt.UTC().Equal(ownerNote1.CreatedAt.UTC()) || !updatedAt.UTC().Equal(t1) {
		t.Fatalf("detail timestamps = (%v, %v), want (%v, %v)", createdAt, updatedAt, ownerNote1.CreatedAt, t1)
	}

	// Another user's note and a missing note produce the same opaque 404 body
	// (ignoring requestId).
	foreignRec := performNotesReadRequest(router, fmt.Sprintf("/api/v1/notes/%d", ownerNote1.ID), otherToken, true)
	if otherToken == ownerToken {
		t.Fatal("test tokens unexpectedly identical")
	}
	foreignNormalized := assertNotesReadNotFound(t, foreignRec, ownerNote1.Title, ownerNote1.Content, "owner content")
	missingRec := performNotesReadRequest(router, "/api/v1/notes/999999999", ownerToken, true)
	missingNormalized := assertNotesReadNotFound(t, missingRec)
	if foreignNormalized != missingNormalized {
		t.Fatalf("foreign 404 %s differs from missing 404 %s", foreignNormalized, missingNormalized)
	}

	// Malformed ids are validation errors with details.id, not 404.
	invalidIDs := []string{
		"not-a-number",
		"12abc",
		"0",
		"-1",
		"999999999999999999999999999999",
	}
	for _, invalidID := range invalidIDs {
		t.Run("invalid id "+invalidID, func(t *testing.T) {
			rec := performNotesReadRequest(router, "/api/v1/notes/"+invalidID, ownerToken, true)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400; body=%s", rec.Code, rec.Body.String())
			}
			envelope := decodeRegisterJSON(t, rec.Body.Bytes())
			errorObject, ok := envelope["error"].(map[string]any)
			if !ok || errorObject["code"] != apierror.CodeValidationError || errorObject["message"] != apierror.MessageValidationError {
				t.Fatalf("400 error = %#v", envelope["error"])
			}
			details, ok := errorObject["details"].(map[string]any)
			if !ok {
				t.Fatalf("details = %#v, want object", errorObject["details"])
			}
			if message, _ := details["id"].(string); strings.TrimSpace(message) == "" {
				t.Fatalf("details = %#v, want non-empty id message", details)
			}
			assertNoInternalLeak(t, rec.Body.String(), ownerNote1.Title, ownerNote1.Content, "owner content")
		})
	}

	// The owner's note remains readable after failed foreign access and the
	// other user's note remains untouched.
	rec = performNotesReadRequest(router, fmt.Sprintf("/api/v1/notes/%d", otherNote.ID), otherToken, true)
	if rec.Code != http.StatusOK {
		t.Fatalf("other own detail status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	if stored := loadStoredNote(t, ctx, db, ownerNote1.ID); stored.userID != owner.ID || stored.title != "Owner first" || stored.content != "owner content 1" {
		t.Fatalf("owner note changed after foreign reads: %+v", stored)
	}
}

func TestNotesReadAPIUnauthorizedFailClosedIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := newNotesReadTestRouter(ctx, db)
	user := createNotesTestUser(t, ctx, db, "notes.read.auth")
	repo := notes.NewPostgresStore(db)
	note, err := repo.Create(ctx, user.ID, "Rahasia Judul", "Rahasia Isi")
	if err != nil {
		t.Fatalf("create note: %v", err)
	}

	now := time.Now().UTC()
	validToken, _ := createNotesReadTestSession(t, ctx, db, user.ID, now.Add(time.Hour))

	revokedToken, revokedSession := createNotesReadTestSession(t, ctx, db, user.ID, now.Add(time.Hour))
	if _, err := db.ExecContext(ctx, `UPDATE sessions SET revoked_at = now() WHERE id = $1`, revokedSession.ID); err != nil {
		t.Fatalf("revoke session: %v", err)
	}

	expiredToken, _ := createNotesReadTestSession(t, ctx, db, user.ID, now.Add(-time.Minute))
	unknownToken, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("generate unknown token: %v", err)
	}

	paths := []string{
		"/api/v1/notes",
		fmt.Sprintf("/api/v1/notes/%d", note.ID),
		"/api/v1/notes/not-a-number",
		"/api/v1/notes/999999999999999999999999999999",
	}
	cases := []struct {
		name          string
		token         string
		includeCookie bool
	}{
		{name: "missing cookie", includeCookie: false},
		{name: "unknown token", token: unknownToken, includeCookie: true},
		{name: "revoked session", token: revokedToken, includeCookie: true},
		{name: "expired session", token: expiredToken, includeCookie: true},
		{name: "active token is not used", token: validToken + "tampered", includeCookie: true},
	}

	for _, tc := range cases {
		for _, path := range paths {
			t.Run(tc.name+" "+path, func(t *testing.T) {
				rec := performNotesReadRequest(router, path, tc.token, tc.includeCookie)
				if rec.Code != http.StatusUnauthorized {
					t.Fatalf("status = %d, want 401; body=%s", rec.Code, rec.Body.String())
				}
				headerID := assertNotesReadSuccessHeaders(t, rec)
				envelope := decodeRegisterJSON(t, rec.Body.Bytes())
				if len(envelope) != 1 {
					t.Fatalf("401 envelope keys = %v, want only error", envelope)
				}
				errorObject, ok := envelope["error"].(map[string]any)
				if !ok || len(errorObject) != 3 {
					t.Fatalf("401 error = %#v, want code, message, requestId", envelope["error"])
				}
				if errorObject["code"] != apierror.CodeUnauthenticated || errorObject["message"] != apierror.MessageUnauthenticated {
					t.Fatalf("401 error = %#v", errorObject)
				}
				if errorObject["requestId"] != headerID {
					t.Fatalf("error.requestId = %v, want %q", errorObject["requestId"], headerID)
				}
				if _, hasDetails := errorObject["details"]; hasDetails {
					t.Fatalf("401 must not include details: %s", rec.Body.String())
				}
				assertNoInternalLeak(t, rec.Body.String(), "Rahasia Judul", "Rahasia Isi", validToken, revokedToken, expiredToken, unknownToken)
			})
		}
	}
}
