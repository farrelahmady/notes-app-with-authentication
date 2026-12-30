package tests

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"peo.local/app/internal/auth"
	"peo.local/app/internal/auth/session"
	"peo.local/app/internal/httpapi"
	"peo.local/app/internal/notes"
)

func performNotesWriteRequest(router http.Handler, method, target, token string, includeCookie bool, body string) *httptest.ResponseRecorder {
	var reader io.Reader
	if body != "" {
		reader = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, target, reader)
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if includeCookie {
		req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: token})
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func assertNotesWriteValidationError(t *testing.T, rec *httptest.ResponseRecorder, forbidden ...string) {
	t.Helper()
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400; body=%s", rec.Code, rec.Body.String())
	}
	headerID := assertNotesReadSuccessHeaders(t, rec)
	envelope := decodeRegisterJSON(t, rec.Body.Bytes())
	if len(envelope) != 1 {
		t.Fatalf("400 envelope keys = %v, want only error", envelope)
	}
	errorObject, ok := envelope["error"].(map[string]any)
	if !ok {
		t.Fatalf("400 missing error object: %s", rec.Body.String())
	}
	if errorObject["code"] != httpapi.CodeValidationError || errorObject["message"] != httpapi.MessageValidationError {
		t.Fatalf("400 error = %#v", errorObject)
	}
	if errorObject["requestId"] != headerID {
		t.Fatalf("error.requestId = %v, want %q", errorObject["requestId"], headerID)
	}
	details, ok := errorObject["details"].([]any)
	if !ok || len(details) == 0 {
		t.Fatalf("400 details = %#v, want non-empty array", errorObject["details"])
	}
	for _, raw := range details {
		detail, ok := raw.(map[string]any)
		if !ok {
			t.Fatalf("400 detail = %#v, want object", raw)
		}
		if field, _ := detail["field"].(string); field == "" {
			t.Fatalf("400 detail missing field: %#v", detail)
		}
		if code, _ := detail["code"].(string); code == "" {
			t.Fatalf("400 detail missing code: %#v", detail)
		}
		if message, _ := detail["message"].(string); strings.TrimSpace(message) == "" {
			t.Fatalf("400 detail missing message: %#v", detail)
		}
	}
	assertNoInternalLeak(t, rec.Body.String(), forbidden...)
}

func assertNotesWriteSuccessNote(t *testing.T, rec *httptest.ResponseRecorder, wantStatus int) (notesReadNoteJSON, string) {
	t.Helper()
	if rec.Code != wantStatus {
		t.Fatalf("status = %d, want %d; body=%s", rec.Code, wantStatus, rec.Body.String())
	}
	headerID := assertNotesReadSuccessHeaders(t, rec)
	envelope := decodeNotesReadEnvelope(t, rec)
	if envelope.Meta.RequestID != headerID {
		t.Fatalf("meta.requestId = %q, header = %q", envelope.Meta.RequestID, headerID)
	}
	return decodeNotesReadNote(t, envelope.Data), headerID
}

func TestNotesWriteAPICreateUpdateDeleteLifecycleIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := newNotesReadTestRouter(ctx, db)

	owner := createNotesTestUser(t, ctx, db, "notes.write.owner")
	other := createNotesTestUser(t, ctx, db, "notes.write.other")
	ownerToken, _ := createNotesReadTestSession(t, ctx, db, owner.ID, time.Now().UTC().Add(time.Hour))
	otherToken, _ := createNotesReadTestSession(t, ctx, db, other.ID, time.Now().UTC().Add(time.Hour))

	// Mass-assignment fields id and user_id from the payload must be ignored.
	createBody := fmt.Sprintf(
		`{"title":"  Judul Pertama  ","content":"  Isi persis  ","id":999999,"user_id":%d,"extra":{"nested":true}}`,
		other.ID,
	)
	createRec := performNotesWriteRequest(router, http.MethodPost, "/api/v1/notes", ownerToken, true, createBody)
	createdNote, _ := assertNotesWriteSuccessNote(t, createRec, http.StatusCreated)
	if createdNote.ID == "" || createdNote.ID == "999999" {
		t.Fatalf("created id = %q, want server-generated id", createdNote.ID)
	}
	if createdNote.UserID != strconv.FormatInt(owner.ID, 10) {
		t.Fatalf("created user_id = %q, want session owner %d", createdNote.UserID, owner.ID)
	}
	if createdNote.Title != "Judul Pertama" || createdNote.Content != "  Isi persis  " {
		t.Fatalf("created note = %+v, want trimmed title and verbatim content", createdNote)
	}
	createdID, err := strconv.ParseInt(createdNote.ID, 10, 64)
	if err != nil || createdID <= 0 {
		t.Fatalf("parse created id %q: %v", createdNote.ID, err)
	}
	if _, err := time.Parse(time.RFC3339Nano, createdNote.CreatedAt); err != nil {
		t.Fatalf("created_at %q is not RFC3339: %v", createdNote.CreatedAt, err)
	}
	if _, err := time.Parse(time.RFC3339Nano, createdNote.UpdatedAt); err != nil {
		t.Fatalf("updated_at %q is not RFC3339: %v", createdNote.UpdatedAt, err)
	}

	storedCreated := loadStoredNote(t, ctx, db, createdID)
	if storedCreated.userID != owner.ID || storedCreated.title != "Judul Pertama" || storedCreated.content != "  Isi persis  " {
		t.Fatalf("stored created note = %+v", storedCreated)
	}

	// Update is a full replacement, preserves id/user_id/created_at, refreshes
	// updated_at, and trims only the title.
	pinnedUpdatedAt := time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)
	if _, err := db.ExecContext(ctx, `UPDATE notes SET updated_at = $2 WHERE id = $1`, createdID, pinnedUpdatedAt); err != nil {
		t.Fatalf("pin updated_at: %v", err)
	}
	updateBody := fmt.Sprintf(
		`{"title":"  Judul Baru  ","content":"Isi baru tanpa trim  ","id":123456,"user_id":%d}`,
		other.ID,
	)
	updateRec := performNotesWriteRequest(router, http.MethodPut, fmt.Sprintf("/api/v1/notes/%d", createdID), ownerToken, true, updateBody)
	updatedNote, _ := assertNotesWriteSuccessNote(t, updateRec, http.StatusOK)
	if updatedNote.ID != createdNote.ID || updatedNote.UserID != createdNote.UserID {
		t.Fatalf("updated identity = (%q, %q), want (%q, %q)", updatedNote.ID, updatedNote.UserID, createdNote.ID, createdNote.UserID)
	}
	if updatedNote.Title != "Judul Baru" || updatedNote.Content != "Isi baru tanpa trim  " {
		t.Fatalf("updated note = %+v", updatedNote)
	}
	if updatedNote.CreatedAt != createdNote.CreatedAt {
		t.Fatalf("updated created_at = %q, want unchanged %q", updatedNote.CreatedAt, createdNote.CreatedAt)
	}
	updatedAt, err := time.Parse(time.RFC3339Nano, updatedNote.UpdatedAt)
	if err != nil {
		t.Fatalf("parse updated_at: %v", err)
	}
	if !updatedAt.After(pinnedUpdatedAt) {
		t.Fatalf("updated_at = %v, want after pinned timestamp", updatedAt)
	}
	storedUpdated := loadStoredNote(t, ctx, db, createdID)
	if storedUpdated.userID != owner.ID ||
		storedUpdated.title != "Judul Baru" ||
		storedUpdated.content != "Isi baru tanpa trim  " ||
		!storedUpdated.createdAt.UTC().Equal(storedCreated.createdAt.UTC()) {
		t.Fatalf("stored updated note = %+v", storedUpdated)
	}

	// Empty content is a valid full replacement.
	emptyRec := performNotesWriteRequest(
		router,
		http.MethodPut,
		fmt.Sprintf("/api/v1/notes/%d", createdID),
		ownerToken,
		true,
		`{"title":"Kosong","content":""}`,
	)
	emptyNote, _ := assertNotesWriteSuccessNote(t, emptyRec, http.StatusOK)
	if emptyNote.Content != "" || emptyNote.Title != "Kosong" {
		t.Fatalf("empty content update = %+v", emptyNote)
	}

	// Delete returns only the id, removes the row, and all later access is 404.
	deleteRec := performNotesWriteRequest(router, http.MethodDelete, fmt.Sprintf("/api/v1/notes/%d", createdID), ownerToken, true, "")
	if deleteRec.Code != http.StatusOK {
		t.Fatalf("delete status = %d, want 200; body=%s", deleteRec.Code, deleteRec.Body.String())
	}
	headerID := assertNotesReadSuccessHeaders(t, deleteRec)
	deleteEnvelope := decodeNotesReadEnvelope(t, deleteRec)
	if deleteEnvelope.Meta.RequestID != headerID {
		t.Fatalf("delete meta.requestId = %q, header = %q", deleteEnvelope.Meta.RequestID, headerID)
	}
	var deletedData map[string]any
	if err := json.Unmarshal(deleteEnvelope.Data, &deletedData); err != nil {
		t.Fatalf("decode delete data: %v; raw=%s", err, string(deleteEnvelope.Data))
	}
	if len(deletedData) != 1 || deletedData["id"] != createdNote.ID {
		t.Fatalf("delete data = %#v, want only id %q", deletedData, createdNote.ID)
	}
	if remaining := countStoredNotes(t, ctx, db, createdID); remaining != 0 {
		t.Fatalf("stored rows after delete = %d, want 0", remaining)
	}

	deleteTarget := fmt.Sprintf("/api/v1/notes/%d", createdID)
	for _, method := range []string{http.MethodGet, http.MethodPut, http.MethodDelete} {
		body := ""
		if method == http.MethodPut {
			body = `{"title":"Lagi","content":"Lagi"}`
		}
		rec := performNotesWriteRequest(router, method, deleteTarget, ownerToken, true, body)
		assertNotesReadNotFound(t, rec)
	}

	// The other user's token never sees or mutates the deleted note either.
	otherRec := performNotesWriteRequest(router, http.MethodGet, "/api/v1/notes/999999999", otherToken, true, "")
	assertNotesReadNotFound(t, otherRec)
}

func TestNotesWriteAPIInvalidPayloadsDoNotMutateIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := newNotesReadTestRouter(ctx, db)
	repo := notes.NewPostgresStore(db)

	owner := createNotesTestUser(t, ctx, db, "notes.write.invalid")
	token, _ := createNotesReadTestSession(t, ctx, db, owner.ID, time.Now().UTC().Add(time.Hour))
	baseline, err := repo.Create(ctx, owner.ID, "Baseline", "isi baseline")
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
	beforeRow := loadStoredNote(t, ctx, db, baseline.ID)

	invalidBodies := []struct {
		name string
		body string
	}{
		{name: "malformed json", body: `{"title":`},
		{name: "trailing data", body: `{"title":"a","content":"b"} {"extra":1}`},
		{name: "array body", body: `[{"title":"a","content":"b"}]`},
		{name: "primitive body", body: `"just a string"`},
		{name: "null body", body: `null`},
		{name: "empty body", body: ``},
		{name: "missing title", body: `{"content":"b"}`},
		{name: "null title", body: `{"title":null,"content":"b"}`},
		{name: "blank title", body: `{"title":" \t\n ","content":"b"}`},
		{name: "wrong title type", body: `{"title":7,"content":"b"}`},
		{name: "nul in title", body: `{"title":"RAHASIA\u0000","content":"b"}`},
		{name: "missing content", body: `{"title":"a"}`},
		{name: "null content", body: `{"title":"a","content":null}`},
		{name: "wrong content type", body: `{"title":"a","content":{"x":1}}`},
		{name: "nul in content", body: `{"title":"a","content":"RAHASIA\u0000"}`},
	}

	for _, tc := range invalidBodies {
		t.Run("create "+tc.name, func(t *testing.T) {
			rec := performNotesWriteRequest(router, http.MethodPost, "/api/v1/notes", token, true, tc.body)
			assertNotesWriteValidationError(t, rec, "RAHASIA", "just a string")
			if got := countOwnerNotes(); got != beforeCount {
				t.Fatalf("owner note count after invalid create = %d, want %d", got, beforeCount)
			}
		})
	}

	target := fmt.Sprintf("/api/v1/notes/%d", baseline.ID)
	invalidUpdateBodies := []struct {
		name string
		body string
	}{
		{name: "malformed json", body: `{`},
		{name: "trailing data", body: `{"title":"a","content":"b"} null`},
		{name: "blank title", body: `{"title":"   ","content":"b"}`},
		{name: "missing content", body: `{"title":"a"}`},
		{name: "null content", body: `{"title":"a","content":null}`},
		{name: "wrong title type", body: `{"title":[],"content":"b"}`},
		{name: "nul in title", body: `{"title":"RAHASIA\u0000","content":"b"}`},
		{name: "nul in content", body: `{"title":"a","content":"RAHASIA\u0000"}`},
	}
	for _, tc := range invalidUpdateBodies {
		t.Run("update "+tc.name, func(t *testing.T) {
			rec := performNotesWriteRequest(router, http.MethodPut, target, token, true, tc.body)
			assertNotesWriteValidationError(t, rec, "RAHASIA")
			after := loadStoredNote(t, ctx, db, baseline.ID)
			if after.title != beforeRow.title ||
				after.content != beforeRow.content ||
				after.userID != beforeRow.userID ||
				!after.updatedAt.UTC().Equal(beforeRow.updatedAt.UTC()) {
				t.Fatalf("note changed after invalid update: before=%+v after=%+v", beforeRow, after)
			}
			if got := countOwnerNotes(); got != beforeCount {
				t.Fatalf("owner note count after invalid update = %d, want %d", got, beforeCount)
			}
		})
	}

	// An invalid payload is still rejected with 400 even when the path id is
	// invalid, before any lookup or mutation.
	rec := performNotesWriteRequest(router, http.MethodPut, "/api/v1/notes/not-an-id", token, true, `{"title":"","content":"b"}`)
	assertNotesWriteValidationError(t, rec)
	if got := countOwnerNotes(); got != beforeCount {
		t.Fatalf("owner note count after invalid update/id = %d, want %d", got, beforeCount)
	}
}

func TestNotesWriteAPIOwnershipIsolationAndUniform404Integration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := newNotesReadTestRouter(ctx, db)
	repo := notes.NewPostgresStore(db)

	owner := createNotesTestUser(t, ctx, db, "notes.write.iso.owner")
	other := createNotesTestUser(t, ctx, db, "notes.write.iso.other")
	ownerToken, _ := createNotesReadTestSession(t, ctx, db, owner.ID, time.Now().UTC().Add(time.Hour))
	otherToken, _ := createNotesReadTestSession(t, ctx, db, other.ID, time.Now().UTC().Add(time.Hour))

	ownerNote, err := repo.Create(ctx, owner.ID, "Rahasia Owner", "isi rahasia owner")
	if err != nil {
		t.Fatalf("create owner note: %v", err)
	}
	otherNote, err := repo.Create(ctx, other.ID, "Rahasia Other", "isi rahasia other")
	if err != nil {
		t.Fatalf("create other note: %v", err)
	}
	ownerBefore := loadStoredNote(t, ctx, db, ownerNote.ID)
	otherBefore := loadStoredNote(t, ctx, db, otherNote.ID)

	ownerTarget := fmt.Sprintf("/api/v1/notes/%d", ownerNote.ID)
	otherTarget := fmt.Sprintf("/api/v1/notes/%d", otherNote.ID)

	// Foreign user update never mutates the owner's note.
	foreignUpdate := performNotesWriteRequest(router, http.MethodPut, ownerTarget, otherToken, true, `{"title":"Dibajak","content":"diubah"}`)
	foreignUpdateNormalized := assertNotesReadNotFound(t, foreignUpdate, "Rahasia Owner", "isi rahasia owner", "Dibajak", "diubah")
	afterForeignUpdate := loadStoredNote(t, ctx, db, ownerNote.ID)
	if afterForeignUpdate.userID != owner.ID ||
		afterForeignUpdate.title != ownerBefore.title ||
		afterForeignUpdate.content != ownerBefore.content ||
		!afterForeignUpdate.updatedAt.UTC().Equal(ownerBefore.updatedAt.UTC()) {
		t.Fatalf("owner note changed by foreign update: before=%+v after=%+v", ownerBefore, afterForeignUpdate)
	}

	// Foreign user delete never removes the owner's note.
	foreignDelete := performNotesWriteRequest(router, http.MethodDelete, ownerTarget, otherToken, true, "")
	foreignDeleteNormalized := assertNotesReadNotFound(t, foreignDelete, "Rahasia Owner", "isi rahasia owner")
	if remaining := countStoredNotes(t, ctx, db, ownerNote.ID); remaining != 1 {
		t.Fatalf("owner note rows after foreign delete = %d, want 1", remaining)
	}

	// The owner cannot mutate the other user's note either.
	ownerAgainstOtherUpdate := performNotesWriteRequest(router, http.MethodPut, otherTarget, ownerToken, true, `{"title":"Dibajak","content":"diubah"}`)
	ownerAgainstOtherUpdateNormalized := assertNotesReadNotFound(t, ownerAgainstOtherUpdate, "Rahasia Other", "isi rahasia other", "Dibajak", "diubah")
	ownerAgainstOtherDelete := performNotesWriteRequest(router, http.MethodDelete, otherTarget, ownerToken, true, "")
	ownerAgainstOtherDeleteNormalized := assertNotesReadNotFound(t, ownerAgainstOtherDelete, "Rahasia Other", "isi rahasia other")
	afterOther := loadStoredNote(t, ctx, db, otherNote.ID)
	if afterOther.userID != other.ID ||
		afterOther.title != otherBefore.title ||
		afterOther.content != otherBefore.content ||
		!afterOther.updatedAt.UTC().Equal(otherBefore.updatedAt.UTC()) {
		t.Fatalf("other note changed by owner attempts: before=%+v after=%+v", otherBefore, afterOther)
	}

	// Missing ids and invalid ids produce the same opaque 404 bodies as
	// foreign-owned notes for both PUT and DELETE.
	missingUpdate := performNotesWriteRequest(router, http.MethodPut, "/api/v1/notes/999999999", ownerToken, true, `{"title":"x","content":"y"}`)
	missingUpdateNormalized := assertNotesReadNotFound(t, missingUpdate)
	missingDelete := performNotesWriteRequest(router, http.MethodDelete, "/api/v1/notes/999999999", ownerToken, true, "")
	missingDeleteNormalized := assertNotesReadNotFound(t, missingDelete)

	invalidIDs := []string{"not-a-number", "12abc", "0", "-1", "999999999999999999999999999999"}
	for _, invalidID := range invalidIDs {
		target := "/api/v1/notes/" + invalidID
		updateRec := performNotesWriteRequest(router, http.MethodPut, target, ownerToken, true, `{"title":"x","content":"y"}`)
		updateNormalized := assertNotesReadNotFound(t, updateRec)
		if updateNormalized != missingUpdateNormalized || updateNormalized != foreignUpdateNormalized || updateNormalized != ownerAgainstOtherUpdateNormalized {
			t.Fatalf("PUT 404 for id %q differs: got %s, missing %s, foreign %s", invalidID, updateNormalized, missingUpdateNormalized, foreignUpdateNormalized)
		}
		deleteRec := performNotesWriteRequest(router, http.MethodDelete, target, ownerToken, true, "")
		deleteNormalized := assertNotesReadNotFound(t, deleteRec)
		if deleteNormalized != missingDeleteNormalized || deleteNormalized != foreignDeleteNormalized || deleteNormalized != ownerAgainstOtherDeleteNormalized {
			t.Fatalf("DELETE 404 for id %q differs: got %s, missing %s, foreign %s", invalidID, deleteNormalized, missingDeleteNormalized, foreignDeleteNormalized)
		}
	}
	if missingUpdateNormalized != foreignUpdateNormalized || missingUpdateNormalized != ownerAgainstOtherUpdateNormalized {
		t.Fatalf("PUT 404 bodies differ: missing=%s foreign=%s otherForeign=%s", missingUpdateNormalized, foreignUpdateNormalized, ownerAgainstOtherUpdateNormalized)
	}
	if missingDeleteNormalized != foreignDeleteNormalized || missingDeleteNormalized != ownerAgainstOtherDeleteNormalized {
		t.Fatalf("DELETE 404 bodies differ: missing=%s foreign=%s otherForeign=%s", missingDeleteNormalized, foreignDeleteNormalized, ownerAgainstOtherDeleteNormalized)
	}

	// Both notes remain intact and still readable by their owners.
	ownerDetail := performNotesWriteRequest(router, http.MethodGet, ownerTarget, ownerToken, true, "")
	detailNote, _ := assertNotesWriteSuccessNote(t, ownerDetail, http.StatusOK)
	if detailNote.Title != "Rahasia Owner" || detailNote.Content != "isi rahasia owner" {
		t.Fatalf("owner note after failed mutations = %+v", detailNote)
	}
	if remaining := countStoredNotes(t, ctx, db, otherNote.ID); remaining != 1 {
		t.Fatalf("other note rows after failed mutations = %d, want 1", remaining)
	}
}

func TestNotesWriteAPIUnauthorizedFailClosedIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := newNotesReadTestRouter(ctx, db)
	repo := notes.NewPostgresStore(db)

	user := createNotesTestUser(t, ctx, db, "notes.write.auth")
	note, err := repo.Create(ctx, user.ID, "Rahasia Judul", "Rahasia Isi")
	if err != nil {
		t.Fatalf("create note: %v", err)
	}
	before := loadStoredNote(t, ctx, db, note.ID)
	var beforeTotal int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM notes`).Scan(&beforeTotal); err != nil {
		t.Fatalf("count notes: %v", err)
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

	noteTarget := fmt.Sprintf("/api/v1/notes/%d", note.ID)
	requests := []struct {
		name   string
		method string
		target string
		body   string
	}{
		{name: "create malformed", method: http.MethodPost, target: "/api/v1/notes", body: `{`},
		{name: "create valid", method: http.MethodPost, target: "/api/v1/notes", body: `{"title":"Baru","content":"Isi baru"}`},
		{name: "update valid id", method: http.MethodPut, target: noteTarget, body: `{"title":"Ubah","content":"Ubah isi"}`},
		{name: "update malformed body", method: http.MethodPut, target: noteTarget, body: `{`},
		{name: "update invalid id", method: http.MethodPut, target: "/api/v1/notes/not-a-number", body: `{"title":"Ubah","content":"Ubah isi"}`},
		{name: "delete valid id", method: http.MethodDelete, target: noteTarget},
		{name: "delete invalid id", method: http.MethodDelete, target: "/api/v1/notes/not-a-number"},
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
		{name: "tampered active token", token: validToken + "tampered", includeCookie: true},
	}

	for _, tc := range cases {
		for _, reqCase := range requests {
			t.Run(tc.name+" "+reqCase.name, func(t *testing.T) {
				rec := performNotesWriteRequest(router, reqCase.method, reqCase.target, tc.token, tc.includeCookie, reqCase.body)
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
				if errorObject["code"] != httpapi.CodeUnauthorized || errorObject["message"] != httpapi.MessageUnauthorized {
					t.Fatalf("401 error = %#v", errorObject)
				}
				if errorObject["requestId"] != headerID {
					t.Fatalf("error.requestId = %v, want %q", errorObject["requestId"], headerID)
				}
				if _, hasDetails := errorObject["details"]; hasDetails {
					t.Fatalf("401 must not include details: %s", rec.Body.String())
				}
				assertNoInternalLeak(
					t,
					rec.Body.String(),
					"Rahasia Judul",
					"Rahasia Isi",
					"Ubah",
					validToken,
					revokedToken,
					expiredToken,
					unknownToken,
				)
			})
		}
	}

	after := loadStoredNote(t, ctx, db, note.ID)
	if after.title != before.title || after.content != before.content || after.userID != before.userID || !after.updatedAt.UTC().Equal(before.updatedAt.UTC()) {
		t.Fatalf("note changed by unauthorized requests: before=%+v after=%+v", before, after)
	}
	var afterTotal int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM notes`).Scan(&afterTotal); err != nil {
		t.Fatalf("count notes after: %v", err)
	}
	if afterTotal != beforeTotal {
		t.Fatalf("total notes after unauthorized requests = %d, want %d", afterTotal, beforeTotal)
	}
}
