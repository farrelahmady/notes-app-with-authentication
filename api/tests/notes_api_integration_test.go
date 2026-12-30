package tests

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"peo.local/app/internal/apierror"
	"peo.local/app/internal/auth/session"
	"peo.local/app/internal/httpapi"
	"peo.local/app/internal/notes"
)

func notesSuiteAssertSuccessData(t *testing.T, rec *httptest.ResponseRecorder, wantStatus int) json.RawMessage {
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
		t.Fatalf("Set-Cookie = %v, want none", got)
	}
	headerID := rec.Header().Get(httpapi.RequestIDHeader)
	if len(headerID) != 32 {
		t.Fatalf("X-Request-ID = %q, want 32 chars", headerID)
	}
	envelope := decodeRegisterJSON(t, rec.Body.Bytes())
	if len(envelope) != 2 {
		t.Fatalf("success envelope keys = %v, want data and meta", envelope)
	}
	meta, ok := envelope["meta"].(map[string]any)
	if !ok || len(meta) != 1 || meta["requestId"] != headerID {
		t.Fatalf("meta = %#v, want requestId %q", envelope["meta"], headerID)
	}
	data, ok := envelope["data"]
	if !ok {
		t.Fatalf("success envelope missing data: %s", rec.Body.String())
	}
	encoded, err := json.Marshal(data)
	if err != nil {
		t.Fatalf("re-encode success data: %v", err)
	}
	return encoded
}

func notesSuiteAssertValidationError(t *testing.T, rec *httptest.ResponseRecorder, forbidden ...string) {
	t.Helper()
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400; body=%s", rec.Code, rec.Body.String())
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
	envelope := decodeRegisterJSON(t, rec.Body.Bytes())
	if len(envelope) != 1 {
		t.Fatalf("400 envelope keys = %v, want only error", envelope)
	}
	errorObject, ok := envelope["error"].(map[string]any)
	if !ok || len(errorObject) != 4 {
		t.Fatalf("400 error = %#v, want code, message, details, requestId", envelope["error"])
	}
	if errorObject["code"] != apierror.CodeValidationError || errorObject["message"] != apierror.MessageValidationError {
		t.Fatalf("400 error = %#v", errorObject)
	}
	if errorObject["requestId"] != headerID {
		t.Fatalf("error.requestId = %v, want %q", errorObject["requestId"], headerID)
	}
	details, ok := errorObject["details"].(map[string]any)
	if !ok || len(details) == 0 {
		t.Fatalf("400 details = %#v, want non-empty object", errorObject["details"])
	}
	for field, raw := range details {
		message, _ := raw.(string)
		if strings.TrimSpace(field) == "" || strings.TrimSpace(message) == "" {
			t.Fatalf("400 detail = (%q, %#v), want non-empty field and message", field, raw)
		}
	}
	assertNoInternalLeak(t, rec.Body.String(), forbidden...)
}

func notesSuiteAssertUnauthorized(t *testing.T, rec *httptest.ResponseRecorder, forbidden ...string) string {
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
		t.Fatalf("Set-Cookie = %v, want none on 401", got)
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
	assertNoInternalLeak(t, rec.Body.String(), forbidden...)

	normalized := make(map[string]any, len(errorObject))
	for key, value := range errorObject {
		if key != "requestId" {
			normalized[key] = value
		}
	}
	encoded, err := json.Marshal(normalized)
	if err != nil {
		t.Fatalf("marshal normalized 401 error: %v", err)
	}
	return string(encoded)
}

func notesSuiteAssertNotFound(t *testing.T, rec *httptest.ResponseRecorder, forbidden ...string) string {
	t.Helper()
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404; body=%s", rec.Code, rec.Body.String())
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
	envelope := decodeRegisterJSON(t, rec.Body.Bytes())
	if len(envelope) != 1 {
		t.Fatalf("404 envelope keys = %v, want only error", envelope)
	}
	errorObject, ok := envelope["error"].(map[string]any)
	if !ok || len(errorObject) != 3 {
		t.Fatalf("404 error = %#v, want code, message, requestId", envelope["error"])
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
	assertNoInternalLeak(t, rec.Body.String(), forbidden...)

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

func TestNotesAPIAcceptanceCRUDAndPersistenceIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := newNotesReadTestRouter(ctx, db)

	owner := createNotesTestUser(t, ctx, db, "notes.acceptance.crud.owner")
	other := createNotesTestUser(t, ctx, db, "notes.acceptance.crud.other")
	ownerToken, _ := createNotesReadTestSession(t, ctx, db, owner.ID, time.Now().UTC().Add(time.Hour))
	ownerID := strconv.FormatInt(owner.ID, 10)

	// Empty list must be a JSON array rather than null.
	rec := performNotesWriteRequest(router, http.MethodGet, "/api/v1/notes", ownerToken, true, "")
	data := notesSuiteAssertSuccessData(t, rec, http.StatusOK)
	if strings.TrimSpace(string(data)) != "[]" {
		t.Fatalf("empty list data = %s, want []", string(data))
	}

	// Create trims the title, stores content verbatim, and ignores client
	// supplied id/user_id fields.
	payloadID := other.ID + 999999
	payloadIDString := strconv.FormatInt(payloadID, 10)
	createBody := fmt.Sprintf(
		`{"title":"  Judul Awal  ","content":"  Isi awal  ","id":%s,"user_id":%d,"ignored":{"x":1}}`,
		payloadIDString,
		other.ID,
	)
	rec = performNotesWriteRequest(router, http.MethodPost, "/api/v1/notes", ownerToken, true, createBody)
	data = notesSuiteAssertSuccessData(t, rec, http.StatusCreated)
	created := decodeNotesReadNote(t, data)
	if created.ID == "" || created.ID == payloadIDString {
		t.Fatalf("created id = %q, want server-generated id", created.ID)
	}
	if created.UserID != ownerID {
		t.Fatalf("created user_id = %q, want session owner %q", created.UserID, ownerID)
	}
	if created.Title != "Judul Awal" || created.Content != "  Isi awal  " {
		t.Fatalf("created note = %+v, want trimmed title and verbatim content", created)
	}
	createdID, err := strconv.ParseInt(created.ID, 10, 64)
	if err != nil || createdID <= 0 {
		t.Fatalf("parse created id %q: %v", created.ID, err)
	}
	if _, err := time.Parse(time.RFC3339Nano, created.CreatedAt); err != nil {
		t.Fatalf("created_at %q is not RFC3339: %v", created.CreatedAt, err)
	}
	if _, err := time.Parse(time.RFC3339Nano, created.UpdatedAt); err != nil {
		t.Fatalf("updated_at %q is not RFC3339: %v", created.UpdatedAt, err)
	}

	storedCreated := loadStoredNote(t, ctx, db, createdID)
	if storedCreated.userID != owner.ID ||
		storedCreated.title != "Judul Awal" ||
		storedCreated.content != "  Isi awal  " {
		t.Fatalf("stored created note = %+v", storedCreated)
	}
	var nullOwnerRows int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM notes WHERE user_id IS NULL`).Scan(&nullOwnerRows); err != nil {
		t.Fatalf("count notes with null user_id: %v", err)
	}
	if nullOwnerRows != 0 {
		t.Fatalf("notes with null user_id = %d, want 0", nullOwnerRows)
	}
	var foreignOwnerRows int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM notes WHERE id = $1 AND user_id = $2`, createdID, other.ID).Scan(&foreignOwnerRows); err != nil {
		t.Fatalf("count row owned by payload user: %v", err)
	}
	if foreignOwnerRows != 0 {
		t.Fatalf("notes rows owned by payload user = %d, want 0", foreignOwnerRows)
	}

	// List returns the persisted note with its owner.
	rec = performNotesWriteRequest(router, http.MethodGet, "/api/v1/notes", ownerToken, true, "")
	data = notesSuiteAssertSuccessData(t, rec, http.StatusOK)
	var list []notesReadNoteJSON
	if err := json.Unmarshal(data, &list); err != nil {
		t.Fatalf("decode list: %v; data=%s", err, string(data))
	}
	if len(list) != 1 || list[0].ID != created.ID || list[0].UserID != ownerID ||
		list[0].Title != "Judul Awal" || list[0].Content != "  Isi awal  " {
		t.Fatalf("owner list = %+v, want only created note %+v", list, created)
	}

	// Detail returns the persisted note.
	noteTarget := fmt.Sprintf("/api/v1/notes/%d", createdID)
	rec = performNotesWriteRequest(router, http.MethodGet, noteTarget, ownerToken, true, "")
	data = notesSuiteAssertSuccessData(t, rec, http.StatusOK)
	detail := decodeNotesReadNote(t, data)
	if detail != created {
		t.Fatalf("detail = %+v, want %+v", detail, created)
	}

	// Update trims the title, stores content verbatim, keeps ownership and id,
	// preserves created_at, and refreshes updated_at.
	pinnedUpdatedAt := time.Date(2001, 2, 3, 4, 5, 6, 0, time.UTC)
	if _, err := db.ExecContext(ctx, `UPDATE notes SET updated_at = $2 WHERE id = $1`, createdID, pinnedUpdatedAt); err != nil {
		t.Fatalf("pin updated_at: %v", err)
	}
	updateBody := fmt.Sprintf(
		`{"title":"  Judul Baru  ","content":"Isi baru  ","id":%s,"user_id":%d}`,
		payloadIDString,
		other.ID,
	)
	rec = performNotesWriteRequest(router, http.MethodPut, noteTarget, ownerToken, true, updateBody)
	data = notesSuiteAssertSuccessData(t, rec, http.StatusOK)
	updated := decodeNotesReadNote(t, data)
	if updated.ID != created.ID || updated.UserID != ownerID {
		t.Fatalf("updated identity = (%q, %q), want (%q, %q)", updated.ID, updated.UserID, created.ID, ownerID)
	}
	if updated.Title != "Judul Baru" || updated.Content != "Isi baru  " {
		t.Fatalf("updated note = %+v", updated)
	}
	if updated.CreatedAt != created.CreatedAt {
		t.Fatalf("updated created_at = %q, want unchanged %q", updated.CreatedAt, created.CreatedAt)
	}
	parsedUpdatedAt, err := time.Parse(time.RFC3339Nano, updated.UpdatedAt)
	if err != nil {
		t.Fatalf("parse updated_at: %v", err)
	}
	if !parsedUpdatedAt.After(pinnedUpdatedAt) {
		t.Fatalf("updated_at = %v, want after pinned timestamp %v", parsedUpdatedAt, pinnedUpdatedAt)
	}
	storedUpdated := loadStoredNote(t, ctx, db, createdID)
	if storedUpdated.userID != owner.ID ||
		storedUpdated.title != "Judul Baru" ||
		storedUpdated.content != "Isi baru  " ||
		!storedUpdated.createdAt.UTC().Equal(storedCreated.createdAt.UTC()) {
		t.Fatalf("stored updated note = %+v", storedUpdated)
	}
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM notes WHERE id = $1 AND user_id = $2`, createdID, other.ID).Scan(&foreignOwnerRows); err != nil {
		t.Fatalf("count row owned by payload user after update: %v", err)
	}
	if foreignOwnerRows != 0 {
		t.Fatalf("notes rows owned by payload user after update = %d, want 0", foreignOwnerRows)
	}

	// Delete returns only the id and removes the row.
	rec = performNotesWriteRequest(router, http.MethodDelete, noteTarget, ownerToken, true, "")
	data = notesSuiteAssertSuccessData(t, rec, http.StatusOK)
	var deleted map[string]any
	if err := json.Unmarshal(data, &deleted); err != nil {
		t.Fatalf("decode delete data: %v; data=%s", err, string(data))
	}
	if len(deleted) != 1 || deleted["id"] != created.ID {
		t.Fatalf("delete data = %#v, want only id %q", deleted, created.ID)
	}
	if remaining := countStoredNotes(t, ctx, db, createdID); remaining != 0 {
		t.Fatalf("stored rows after delete = %d, want 0", remaining)
	}

	// List is empty again after the only note is deleted.
	rec = performNotesWriteRequest(router, http.MethodGet, "/api/v1/notes", ownerToken, true, "")
	data = notesSuiteAssertSuccessData(t, rec, http.StatusOK)
	if strings.TrimSpace(string(data)) != "[]" {
		t.Fatalf("list after delete = %s, want []", string(data))
	}

	// Lifecycle after delete: GET, PUT, and DELETE all return the same opaque 404.
	var normalized404 string
	for _, tc := range []struct {
		name   string
		method string
		body   string
	}{
		{name: "get", method: http.MethodGet},
		{name: "update", method: http.MethodPut, body: `{"title":"Lagi","content":"Lagi"}`},
		{name: "delete", method: http.MethodDelete},
	} {
		rec := performNotesWriteRequest(router, tc.method, noteTarget, ownerToken, true, tc.body)
		normalized := notesSuiteAssertNotFound(t, rec, "Judul Baru", "Isi baru  ")
		if normalized404 == "" {
			normalized404 = normalized
		} else if normalized != normalized404 {
			t.Fatalf("lifecycle %s 404 differs: got %s, want %s", tc.name, normalized, normalized404)
		}
	}
}

func TestNotesAPIAcceptanceValidationMatrixNoMutationIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := newNotesReadTestRouter(ctx, db)
	repo := notes.NewPostgresStore(db)

	owner := createNotesTestUser(t, ctx, db, "notes.acceptance.validation.owner")
	token, _ := createNotesReadTestSession(t, ctx, db, owner.ID, time.Now().UTC().Add(time.Hour))
	baseline, err := repo.Create(ctx, owner.ID, "Baseline", "Isi baseline")
	if err != nil {
		t.Fatalf("create baseline note: %v", err)
	}

	countOwnerNotes := func() int {
		t.Helper()
		var count int
		if err := db.QueryRowContext(ctx, `SELECT count(*) FROM notes WHERE user_id = $1`, owner.ID).Scan(&count); err != nil {
			t.Fatalf("count owner notes: %v", err)
		}
		return count
	}
	beforeCount := countOwnerNotes()
	if beforeCount != 1 {
		t.Fatalf("baseline owner note count = %d, want 1", beforeCount)
	}
	beforeRow := loadStoredNote(t, ctx, db, baseline.ID)
	assertBaselineUnchanged := func(t *testing.T, label string) {
		t.Helper()
		after := loadStoredNote(t, ctx, db, baseline.ID)
		if after.id != beforeRow.id ||
			after.userID != beforeRow.userID ||
			after.title != beforeRow.title ||
			after.content != beforeRow.content ||
			!after.createdAt.UTC().Equal(beforeRow.createdAt.UTC()) ||
			!after.updatedAt.UTC().Equal(beforeRow.updatedAt.UTC()) {
			t.Fatalf("%s mutated baseline note: before=%+v after=%+v", label, beforeRow, after)
		}
		if got := countOwnerNotes(); got != beforeCount {
			t.Fatalf("%s owner note count = %d, want %d", label, got, beforeCount)
		}
	}

	validationCases := []struct {
		name string
		body string
	}{
		{name: "malformed json", body: `{"title":"RAHASIA","content":`},
		{name: "trailing object", body: `{"title":"RAHASIA","content":"b"} {"extra":1}`},
		{name: "trailing literal", body: `{"title":"RAHASIA","content":"b"} null`},
		{name: "array body", body: `[{"title":"RAHASIA","content":"b"}]`},
		{name: "primitive string body", body: `"RAHASIA"`},
		{name: "primitive number body", body: `123`},
		{name: "null body", body: `null`},
		{name: "empty body", body: ``},
		{name: "missing title", body: `{"content":"RAHASIA"}`},
		{name: "empty title", body: `{"title":"","content":"RAHASIA"}`},
		{name: "whitespace title", body: `{"title":" \t\n ","content":"RAHASIA"}`},
		{name: "unicode whitespace title", body: `{"title":"\u00a0\u2003","content":"RAHASIA"}`},
		{name: "null title", body: `{"title":null,"content":"RAHASIA"}`},
		{name: "numeric title", body: `{"title":123,"content":"RAHASIA"}`},
		{name: "array title", body: `{"title":["RAHASIA"],"content":"RAHASIA"}`},
		{name: "nul in title", body: `{"title":"RAHASIA\u0000","content":"RAHASIA"}`},
		{name: "missing content", body: `{"title":"RAHASIA"}`},
		{name: "null content", body: `{"title":"RAHASIA","content":null}`},
		{name: "numeric content", body: `{"title":"RAHASIA","content":123}`},
		{name: "object content", body: `{"title":"RAHASIA","content":{"x":1}}`},
		{name: "nul in content", body: `{"title":"RAHASIA","content":"RAHASIA\u0000"}`},
	}

	for _, tc := range validationCases {
		t.Run("create "+tc.name, func(t *testing.T) {
			rec := performNotesWriteRequest(router, http.MethodPost, "/api/v1/notes", token, true, tc.body)
			notesSuiteAssertValidationError(t, rec, "RAHASIA")
			assertBaselineUnchanged(t, "invalid create")
		})
	}

	baselineTarget := fmt.Sprintf("/api/v1/notes/%d", baseline.ID)
	for _, tc := range validationCases {
		t.Run("update "+tc.name, func(t *testing.T) {
			rec := performNotesWriteRequest(router, http.MethodPut, baselineTarget, token, true, tc.body)
			notesSuiteAssertValidationError(t, rec, "RAHASIA")
			assertBaselineUnchanged(t, "invalid update")
		})
	}

	// The path id format is validated first, so an invalid id yields 400 with
	// details.id even when the payload is also invalid.
	t.Run("update invalid id with invalid payload", func(t *testing.T) {
		rec := performNotesWriteRequest(router, http.MethodPut, "/api/v1/notes/not-an-id", token, true, `{"title":" ","content":"RAHASIA"}`)
		notesSuiteAssertValidationError(t, rec, "RAHASIA")
		envelope := decodeRegisterJSON(t, rec.Body.Bytes())
		details := envelope["error"].(map[string]any)["details"].(map[string]any)
		if message, _ := details["id"].(string); strings.TrimSpace(message) == "" {
			t.Fatalf("details = %#v, want field id", details)
		}
		assertBaselineUnchanged(t, "invalid update with invalid id")
	})
}

func TestNotesAPIAcceptanceUnauthorizedFailClosedIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := newNotesReadTestRouter(ctx, db)
	repo := notes.NewPostgresStore(db)

	owner := createNotesTestUser(t, ctx, db, "notes.acceptance.auth.owner")
	note, err := repo.Create(ctx, owner.ID, "Rahasia Judul", "Rahasia Isi")
	if err != nil {
		t.Fatalf("create note: %v", err)
	}
	beforeRow := loadStoredNote(t, ctx, db, note.ID)
	countNotes := func() int {
		t.Helper()
		var count int
		if err := db.QueryRowContext(ctx, `SELECT count(*) FROM notes`).Scan(&count); err != nil {
			t.Fatalf("count notes: %v", err)
		}
		return count
	}
	beforeTotal := countNotes()

	now := time.Now().UTC()
	validToken, _ := createNotesReadTestSession(t, ctx, db, owner.ID, now.Add(time.Hour))
	revokedToken, revokedSession := createNotesReadTestSession(t, ctx, db, owner.ID, now.Add(time.Hour))
	if _, err := db.ExecContext(ctx, `UPDATE sessions SET revoked_at = now() WHERE id = $1`, revokedSession.ID); err != nil {
		t.Fatalf("revoke session: %v", err)
	}
	expiredToken, _ := createNotesReadTestSession(t, ctx, db, owner.ID, now.Add(-time.Minute))
	unknownToken, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("generate unknown token: %v", err)
	}

	noteTarget := fmt.Sprintf("/api/v1/notes/%d", note.ID)
	requests := []struct {
		name   string
		method string
		target string
		body   string
	}{
		{name: "list", method: http.MethodGet, target: "/api/v1/notes"},
		{name: "create valid body", method: http.MethodPost, target: "/api/v1/notes", body: `{"title":"Baru","content":"Isi baru"}`},
		{name: "create malformed body", method: http.MethodPost, target: "/api/v1/notes", body: `{`},
		{name: "detail existing id", method: http.MethodGet, target: noteTarget},
		{name: "detail missing id", method: http.MethodGet, target: "/api/v1/notes/999999999"},
		{name: "detail invalid id", method: http.MethodGet, target: "/api/v1/notes/not-a-number"},
		{name: "update existing id", method: http.MethodPut, target: noteTarget, body: `{"title":"Diubah","content":"Isi diubah"}`},
		{name: "update missing id", method: http.MethodPut, target: "/api/v1/notes/999999999", body: `{"title":"Diubah","content":"Isi diubah"}`},
		{name: "update invalid id", method: http.MethodPut, target: "/api/v1/notes/not-a-number", body: `{"title":"Diubah","content":"Isi diubah"}`},
		{name: "delete existing id", method: http.MethodDelete, target: noteTarget},
		{name: "delete missing id", method: http.MethodDelete, target: "/api/v1/notes/999999999"},
		{name: "delete invalid id", method: http.MethodDelete, target: "/api/v1/notes/not-a-number"},
	}
	authCases := []struct {
		name          string
		token         string
		includeCookie bool
	}{
		{name: "missing cookie", includeCookie: false},
		{name: "unknown session", token: unknownToken, includeCookie: true},
		{name: "expired session", token: expiredToken, includeCookie: true},
		{name: "revoked session", token: revokedToken, includeCookie: true},
		{name: "tampered session", token: validToken + "tampered", includeCookie: true},
	}

	var normalized401 string
	for _, authCase := range authCases {
		for _, reqCase := range requests {
			t.Run(authCase.name+" "+reqCase.name, func(t *testing.T) {
				rec := performNotesWriteRequest(router, reqCase.method, reqCase.target, authCase.token, authCase.includeCookie, reqCase.body)
				normalized := notesSuiteAssertUnauthorized(
					t,
					rec,
					"Rahasia Judul",
					"Rahasia Isi",
					validToken,
					revokedToken,
					expiredToken,
					unknownToken,
				)
				if normalized401 == "" {
					normalized401 = normalized
				} else if normalized != normalized401 {
					t.Fatalf("401 body differs: got %s, want %s", normalized, normalized401)
				}
			})
		}
	}

	afterRow := loadStoredNote(t, ctx, db, note.ID)
	if afterRow.userID != beforeRow.userID ||
		afterRow.title != beforeRow.title ||
		afterRow.content != beforeRow.content ||
		!afterRow.createdAt.UTC().Equal(beforeRow.createdAt.UTC()) ||
		!afterRow.updatedAt.UTC().Equal(beforeRow.updatedAt.UTC()) {
		t.Fatalf("unauthorized requests mutated note: before=%+v after=%+v", beforeRow, afterRow)
	}
	if afterTotal := countNotes(); afterTotal != beforeTotal {
		t.Fatalf("notes count after unauthorized requests = %d, want %d", afterTotal, beforeTotal)
	}
}

func TestNotesAPIAcceptanceTwoUserIDORAndUniform404Integration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := newNotesReadTestRouter(ctx, db)
	repo := notes.NewPostgresStore(db)

	owner := createNotesTestUser(t, ctx, db, "notes.acceptance.idor.owner")
	other := createNotesTestUser(t, ctx, db, "notes.acceptance.idor.other")
	ownerToken, _ := createNotesReadTestSession(t, ctx, db, owner.ID, time.Now().UTC().Add(time.Hour))
	otherToken, _ := createNotesReadTestSession(t, ctx, db, other.ID, time.Now().UTC().Add(time.Hour))
	ownerID := strconv.FormatInt(owner.ID, 10)
	otherID := strconv.FormatInt(other.ID, 10)

	ownerNote1, err := repo.Create(ctx, owner.ID, "Rahasia Owner 1", "isi owner 1")
	if err != nil {
		t.Fatalf("create owner note 1: %v", err)
	}
	ownerNote2, err := repo.Create(ctx, owner.ID, "Rahasia Owner 2", "isi owner 2")
	if err != nil {
		t.Fatalf("create owner note 2: %v", err)
	}
	otherNote, err := repo.Create(ctx, other.ID, "Rahasia Other", "isi rahasia other")
	if err != nil {
		t.Fatalf("create other note: %v", err)
	}

	// List is isolated per session owner.
	rec := performNotesWriteRequest(router, http.MethodGet, "/api/v1/notes", ownerToken, true, "")
	data := notesSuiteAssertSuccessData(t, rec, http.StatusOK)
	var ownerList []notesReadNoteJSON
	if err := json.Unmarshal(data, &ownerList); err != nil {
		t.Fatalf("decode owner list: %v; data=%s", err, string(data))
	}
	if len(ownerList) != 2 {
		t.Fatalf("owner list len = %d, want 2: %+v", len(ownerList), ownerList)
	}
	ownerSeen := map[string]bool{}
	for _, item := range ownerList {
		if item.UserID != ownerID {
			t.Fatalf("owner list item user_id = %q, want %q", item.UserID, ownerID)
		}
		if item.ID == strconv.FormatInt(otherNote.ID, 10) ||
			item.Title == otherNote.Title ||
			item.Content == otherNote.Content {
			t.Fatalf("owner list leaked another user's note: %+v", item)
		}
		ownerSeen[item.ID] = true
	}
	if !ownerSeen[strconv.FormatInt(ownerNote1.ID, 10)] || !ownerSeen[strconv.FormatInt(ownerNote2.ID, 10)] {
		t.Fatalf("owner list ids = %v, want both owner notes", ownerSeen)
	}

	rec = performNotesWriteRequest(router, http.MethodGet, "/api/v1/notes", otherToken, true, "")
	data = notesSuiteAssertSuccessData(t, rec, http.StatusOK)
	var otherList []notesReadNoteJSON
	if err := json.Unmarshal(data, &otherList); err != nil {
		t.Fatalf("decode other list: %v; data=%s", err, string(data))
	}
	if len(otherList) != 1 ||
		otherList[0].ID != strconv.FormatInt(otherNote.ID, 10) ||
		otherList[0].UserID != otherID ||
		otherList[0].Title != otherNote.Title ||
		otherList[0].Content != otherNote.Content {
		t.Fatalf("other list = %+v, want only note %+v", otherList, otherNote)
	}

	owner1Before := loadStoredNote(t, ctx, db, ownerNote1.ID)
	owner2Before := loadStoredNote(t, ctx, db, ownerNote2.ID)
	otherBefore := loadStoredNote(t, ctx, db, otherNote.ID)
	assertStoredUnchanged := func(t *testing.T, before storedNoteRow) {
		t.Helper()
		if remaining := countStoredNotes(t, ctx, db, before.id); remaining != 1 {
			t.Fatalf("stored rows for note %d = %d, want 1", before.id, remaining)
		}
		after := loadStoredNote(t, ctx, db, before.id)
		if after.id != before.id ||
			after.userID != before.userID ||
			after.title != before.title ||
			after.content != before.content ||
			!after.createdAt.UTC().Equal(before.createdAt.UTC()) ||
			!after.updatedAt.UTC().Equal(before.updatedAt.UTC()) {
			t.Fatalf("note %d changed: before=%+v after=%+v", before.id, before, after)
		}
	}

	var normalized404 string
	compare404 := func(t *testing.T, label string, rec *httptest.ResponseRecorder, forbidden ...string) {
		t.Helper()
		normalized := notesSuiteAssertNotFound(t, rec, forbidden...)
		if normalized404 == "" {
			normalized404 = normalized
		} else if normalized != normalized404 {
			t.Fatalf("%s 404 differs: got %s, want %s", label, normalized, normalized404)
		}
	}

	otherTarget := fmt.Sprintf("/api/v1/notes/%d", otherNote.ID)
	owner1Target := fmt.Sprintf("/api/v1/notes/%d", ownerNote1.ID)

	// Foreign detail, update, and delete for both directions return 404 and do
	// not mutate either user's rows.
	for _, tc := range []struct {
		name          string
		method        string
		target        string
		token         string
		body          string
		forbiddenNote notesReadNoteJSON
	}{
		{
			name:          "owner get other note",
			method:        http.MethodGet,
			target:        otherTarget,
			token:         ownerToken,
			forbiddenNote: noteAsJSON(otherNote),
		},
		{
			name:          "owner update other note",
			method:        http.MethodPut,
			target:        otherTarget,
			token:         ownerToken,
			body:          `{"title":"Dibajak","content":"diubah"}`,
			forbiddenNote: noteAsJSON(otherNote),
		},
		{
			name:          "owner delete other note",
			method:        http.MethodDelete,
			target:        otherTarget,
			token:         ownerToken,
			forbiddenNote: noteAsJSON(otherNote),
		},
		{
			name:          "other get owner note",
			method:        http.MethodGet,
			target:        owner1Target,
			token:         otherToken,
			forbiddenNote: noteAsJSON(ownerNote1),
		},
		{
			name:          "other update owner note",
			method:        http.MethodPut,
			target:        owner1Target,
			token:         otherToken,
			body:          `{"title":"Dibajak","content":"diubah"}`,
			forbiddenNote: noteAsJSON(ownerNote1),
		},
		{
			name:          "other delete owner note",
			method:        http.MethodDelete,
			target:        owner1Target,
			token:         otherToken,
			forbiddenNote: noteAsJSON(ownerNote1),
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := performNotesWriteRequest(router, tc.method, tc.target, tc.token, true, tc.body)
			compare404(
				t,
				tc.name,
				rec,
				tc.forbiddenNote.Title,
				tc.forbiddenNote.Content,
				"Dibajak",
				"diubah",
			)
		})
	}

	// Missing valid ids produce the same opaque 404 for GET, PUT, and DELETE as
	// another user's note.
	for _, tc := range []struct {
		name   string
		method string
		target string
		token  string
		body   string
	}{
		{name: "get missing id", method: http.MethodGet, target: "/api/v1/notes/999999999", token: ownerToken},
		{name: "put missing id", method: http.MethodPut, target: "/api/v1/notes/999999999", token: ownerToken, body: `{"title":"Dibajak","content":"diubah"}`},
		{name: "delete missing id", method: http.MethodDelete, target: "/api/v1/notes/999999999", token: ownerToken},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := performNotesWriteRequest(router, tc.method, tc.target, tc.token, true, tc.body)
			compare404(t, tc.name, rec, "Rahasia", "isi rahasia", "Dibajak", "diubah")
		})
	}

	invalidIDs := []string{"not-a-number", "12abc", "0", "-1", "+1", "1.5", "999999999999999999999999999999"}
	for _, invalidID := range invalidIDs {
		target := "/api/v1/notes/" + invalidID
		for _, method := range []string{http.MethodGet, http.MethodPut, http.MethodDelete} {
			name := method + " invalid id " + invalidID
			t.Run(name, func(t *testing.T) {
				body := ""
				if method == http.MethodPut {
					body = `{"title":"Dibajak","content":"diubah"}`
				}
				rec := performNotesWriteRequest(router, method, target, ownerToken, true, body)
				notesSuiteAssertValidationError(t, rec, "Rahasia", "isi rahasia", "Dibajak", "diubah")
				envelope := decodeRegisterJSON(t, rec.Body.Bytes())
				details := envelope["error"].(map[string]any)["details"].(map[string]any)
				if message, _ := details["id"].(string); strings.TrimSpace(message) == "" {
					t.Fatalf("details = %#v, want field id", details)
				}
			})
		}
	}

	assertStoredUnchanged(t, owner1Before)
	assertStoredUnchanged(t, owner2Before)
	assertStoredUnchanged(t, otherBefore)

	// Legitimate owners can still read their unchanged notes.
	rec = performNotesWriteRequest(router, http.MethodGet, owner1Target, ownerToken, true, "")
	data = notesSuiteAssertSuccessData(t, rec, http.StatusOK)
	if got := decodeNotesReadNote(t, data); got.Title != ownerNote1.Title || got.Content != ownerNote1.Content {
		t.Fatalf("owner note after failed cross-user attempts = %+v", got)
	}
	rec = performNotesWriteRequest(router, http.MethodGet, otherTarget, otherToken, true, "")
	data = notesSuiteAssertSuccessData(t, rec, http.StatusOK)
	if got := decodeNotesReadNote(t, data); got.Title != otherNote.Title || got.Content != otherNote.Content {
		t.Fatalf("other note after failed cross-user attempts = %+v", got)
	}
}

func noteAsJSON(note notes.Note) notesReadNoteJSON {
	return notesReadNoteJSON{
		ID:        strconv.FormatInt(note.ID, 10),
		UserID:    strconv.FormatInt(note.UserID, 10),
		Title:     note.Title,
		Content:   note.Content,
		CreatedAt: note.CreatedAt.UTC().Format(time.RFC3339Nano),
		UpdatedAt: note.UpdatedAt.UTC().Format(time.RFC3339Nano),
	}
}

func TestNotesAPIAcceptanceOwnershipFromSessionPersistedInDatabaseIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := newNotesReadTestRouter(ctx, db)

	owner := createNotesTestUser(t, ctx, db, "notes.acceptance.ownership.owner")
	other := createNotesTestUser(t, ctx, db, "notes.acceptance.ownership.other")
	ownerToken, _ := createNotesReadTestSession(t, ctx, db, owner.ID, time.Now().UTC().Add(time.Hour))
	otherToken, _ := createNotesReadTestSession(t, ctx, db, other.ID, time.Now().UTC().Add(time.Hour))
	ownerID := strconv.FormatInt(owner.ID, 10)
	otherID := strconv.FormatInt(other.ID, 10)

	payloadID := other.ID + 555555
	payloadIDString := strconv.FormatInt(payloadID, 10)
	createBody := fmt.Sprintf(
		`{"title":"  Milik Sesi  ","content":"Isi","id":%s,"user_id":%d}`,
		payloadIDString,
		other.ID,
	)
	rec := performNotesWriteRequest(router, http.MethodPost, "/api/v1/notes", ownerToken, true, createBody)
	data := notesSuiteAssertSuccessData(t, rec, http.StatusCreated)
	created := decodeNotesReadNote(t, data)
	if created.ID == "" || created.ID == payloadIDString {
		t.Fatalf("created id = %q, want server-generated id", created.ID)
	}
	if created.UserID != ownerID {
		t.Fatalf("created user_id = %q, want session owner %q", created.UserID, ownerID)
	}
	createdID, err := strconv.ParseInt(created.ID, 10, 64)
	if err != nil || createdID <= 0 {
		t.Fatalf("parse created id %q: %v", created.ID, err)
	}

	var storedUserID int64
	if err := db.QueryRowContext(ctx, `SELECT user_id FROM notes WHERE id = $1`, createdID).Scan(&storedUserID); err != nil {
		t.Fatalf("query notes.user_id after create: %v", err)
	}
	if storedUserID != owner.ID {
		t.Fatalf("notes.user_id after create = %d, want session owner %d", storedUserID, owner.ID)
	}
	var nullOwnerRows int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM notes WHERE user_id IS NULL`).Scan(&nullOwnerRows); err != nil {
		t.Fatalf("count notes with null user_id: %v", err)
	}
	if nullOwnerRows != 0 {
		t.Fatalf("notes with null user_id = %d, want 0", nullOwnerRows)
	}
	var otherOwnedRows int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM notes WHERE id = $1 AND user_id = $2`, createdID, other.ID).Scan(&otherOwnedRows); err != nil {
		t.Fatalf("count note owned by payload user: %v", err)
	}
	if otherOwnedRows != 0 {
		t.Fatalf("note rows owned by payload user = %d, want 0", otherOwnedRows)
	}

	// A payload user_id/id cannot transfer ownership during update either.
	updateBody := fmt.Sprintf(
		`{"title":"Milik Sesi Baru","content":"Isi baru","id":%s,"user_id":%d}`,
		payloadIDString,
		other.ID,
	)
	rec = performNotesWriteRequest(router, http.MethodPut, fmt.Sprintf("/api/v1/notes/%d", createdID), ownerToken, true, updateBody)
	data = notesSuiteAssertSuccessData(t, rec, http.StatusOK)
	updated := decodeNotesReadNote(t, data)
	if updated.ID != created.ID || updated.UserID != ownerID {
		t.Fatalf("updated identity = (%q, %q), want (%q, %q)", updated.ID, updated.UserID, created.ID, ownerID)
	}
	if err := db.QueryRowContext(ctx, `SELECT user_id FROM notes WHERE id = $1`, createdID).Scan(&storedUserID); err != nil {
		t.Fatalf("query notes.user_id after update: %v", err)
	}
	if storedUserID != owner.ID {
		t.Fatalf("notes.user_id after update = %d, want session owner %d", storedUserID, owner.ID)
	}
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM notes WHERE id = $1 AND user_id = $2`, createdID, other.ID).Scan(&otherOwnedRows); err != nil {
		t.Fatalf("count note owned by payload user after update: %v", err)
	}
	if otherOwnedRows != 0 {
		t.Fatalf("note rows owned by payload user after update = %d, want 0", otherOwnedRows)
	}

	// The payload-targeted user still has an empty list; the session owner sees
	// the note with their own user_id.
	rec = performNotesWriteRequest(router, http.MethodGet, "/api/v1/notes", otherToken, true, "")
	data = notesSuiteAssertSuccessData(t, rec, http.StatusOK)
	if strings.TrimSpace(string(data)) != "[]" {
		t.Fatalf("payload-targeted user list = %s, want []", string(data))
	}
	rec = performNotesWriteRequest(router, http.MethodGet, "/api/v1/notes", ownerToken, true, "")
	data = notesSuiteAssertSuccessData(t, rec, http.StatusOK)
	var ownerList []notesReadNoteJSON
	if err := json.Unmarshal(data, &ownerList); err != nil {
		t.Fatalf("decode owner list: %v; data=%s", err, string(data))
	}
	if len(ownerList) != 1 || ownerList[0].ID != created.ID || ownerList[0].UserID != ownerID {
		t.Fatalf("owner list = %+v, want note %s owned by %q", ownerList, created.ID, ownerID)
	}
	if otherID == ownerID {
		t.Fatal("test users unexpectedly share an id")
	}
}
