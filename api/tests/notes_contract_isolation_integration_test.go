package tests

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"peo.local/app/internal/apierror"
	"peo.local/app/internal/httpapi"
)

// notesContractNotFoundSnapshot is the comparable view of a 404 response after
// normalizing only the request-scoped requestId. Every field that must be
// identical between a foreign-owned note and a missing note lives here.
type notesContractNotFoundSnapshot struct {
	StatusCode     int
	ContentType    string
	CacheControl   string
	Code           string
	Message        string
	NormalizedBody string
}

func notesContractAssertBaseHeaders(t *testing.T, resp *integrationResponse, wantStatus int) string {
	t.Helper()
	if resp == nil {
		t.Fatal("respons nil")
	}
	if resp.StatusCode != wantStatus {
		t.Fatalf("status = %d, want %d; body=%s", resp.StatusCode, wantStatus, string(resp.Body))
	}
	if got := resp.Header.Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	if got := resp.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	if got := resp.Header.Values("Set-Cookie"); len(got) != 0 {
		t.Fatalf("Set-Cookie = %v, want none", got)
	}
	requestID := resp.Header.Get(httpapi.RequestIDHeader)
	if len(requestID) != 32 {
		t.Fatalf("X-Request-ID = %q, want 32 chars", requestID)
	}
	return requestID
}

// notesContractAssertSuccess validates the OpenAPI success envelope
// {"data": ..., "meta": {"requestId": ...}} and returns the decoded data.
func notesContractAssertSuccess(t *testing.T, resp *integrationResponse, wantStatus int) (any, string) {
	t.Helper()
	requestID := notesContractAssertBaseHeaders(t, resp, wantStatus)
	envelope := decodeRegisterJSON(t, resp.Body)
	if len(envelope) != 2 {
		t.Fatalf("success envelope keys = %v, want exactly data and meta; body=%s", envelope, string(resp.Body))
	}
	data, hasData := envelope["data"]
	if !hasData {
		t.Fatalf("success envelope missing data: %s", string(resp.Body))
	}
	meta, ok := envelope["meta"].(map[string]any)
	if !ok {
		t.Fatalf("success meta = %#v, want object", envelope["meta"])
	}
	if len(meta) != 1 || meta["requestId"] != requestID {
		t.Fatalf("success meta = %#v, want only requestId %q", meta, requestID)
	}
	assertNoInternalLeak(t, string(resp.Body))
	return data, requestID
}

// notesContractDecodeNote strictly checks the OpenAPI Note projection: exactly
// the six contract fields, all strings, valid identifiers, and RFC3339
// timestamps.
func notesContractDecodeNote(t *testing.T, raw any) notesReadNoteJSON {
	t.Helper()
	obj, ok := raw.(map[string]any)
	if !ok {
		t.Fatalf("note data = %#v, want JSON object", raw)
	}
	requiredKeys := []string{"id", "user_id", "title", "content", "created_at", "updated_at"}
	if len(obj) != len(requiredKeys) {
		t.Fatalf("note keys = %#v, want exactly %v", obj, requiredKeys)
	}
	for _, key := range requiredKeys {
		value, exists := obj[key]
		if !exists {
			t.Fatalf("note missing key %q: %#v", key, obj)
		}
		if _, ok := value.(string); !ok {
			t.Fatalf("note key %q = %#v, want string", key, value)
		}
	}
	encoded, err := json.Marshal(obj)
	if err != nil {
		t.Fatalf("marshal note object: %v", err)
	}
	var note notesReadNoteJSON
	if err := json.Unmarshal(encoded, &note); err != nil {
		t.Fatalf("decode note: %v; raw=%s", err, string(encoded))
	}
	id, err := strconv.ParseInt(note.ID, 10, 64)
	if err != nil || id <= 0 {
		t.Fatalf("note id = %q, want positive decimal string", note.ID)
	}
	userID, err := strconv.ParseInt(note.UserID, 10, 64)
	if err != nil || userID <= 0 {
		t.Fatalf("note user_id = %q, want positive decimal string", note.UserID)
	}
	if _, err := time.Parse(time.RFC3339Nano, note.CreatedAt); err != nil {
		t.Fatalf("note created_at = %q, want RFC3339: %v", note.CreatedAt, err)
	}
	if _, err := time.Parse(time.RFC3339Nano, note.UpdatedAt); err != nil {
		t.Fatalf("note updated_at = %q, want RFC3339: %v", note.UpdatedAt, err)
	}
	return note
}

func notesContractDecodeList(t *testing.T, raw any) []notesReadNoteJSON {
	t.Helper()
	items, ok := raw.([]any)
	if !ok {
		t.Fatalf("list data = %#v, want JSON array", raw)
	}
	list := make([]notesReadNoteJSON, 0, len(items))
	for _, item := range items {
		list = append(list, notesContractDecodeNote(t, item))
	}
	return list
}

func notesContractFindNote(list []notesReadNoteJSON, id string) (notesReadNoteJSON, bool) {
	for _, note := range list {
		if note.ID == id {
			return note, true
		}
	}
	return notesReadNoteJSON{}, false
}

// notesContractAssertNotFound validates the uniform 404 envelope, rejects any
// leaked data or note fields, and returns a snapshot normalized only for
// requestId so callers can compare foreign-owned and missing ids.
func notesContractAssertNotFound(t *testing.T, resp *integrationResponse, forbidden ...string) notesContractNotFoundSnapshot {
	t.Helper()
	requestID := notesContractAssertBaseHeaders(t, resp, http.StatusNotFound)
	body := string(resp.Body)
	assertNoInternalLeak(t, body, forbidden...)
	for _, marker := range []string{
		`"data"`, `"note"`, `"title"`, `"content"`, `"user_id"`, `"owner"`, `"email"`, `"details"`,
	} {
		if strings.Contains(body, marker) {
			t.Fatalf("404 body must not contain %s: %s", marker, body)
		}
	}
	envelope := decodeRegisterJSON(t, resp.Body)
	if len(envelope) != 1 {
		t.Fatalf("404 envelope keys = %v, want only error; body=%s", envelope, body)
	}
	rawError, exists := envelope["error"]
	if !exists {
		t.Fatalf("404 envelope missing error: %s", body)
	}
	errorObject, ok := rawError.(map[string]any)
	if !ok {
		t.Fatalf("404 error = %#v, want object", rawError)
	}
	if len(errorObject) != 3 {
		t.Fatalf("404 error keys = %#v, want only code, message, requestId", errorObject)
	}
	if errorObject["code"] != apierror.CodeNotFound {
		t.Fatalf("404 error.code = %v, want %q", errorObject["code"], apierror.CodeNotFound)
	}
	if errorObject["message"] != apierror.MessageNotFound {
		t.Fatalf("404 error.message = %v, want %q", errorObject["message"], apierror.MessageNotFound)
	}
	if errorObject["requestId"] != requestID {
		t.Fatalf("404 error.requestId = %v, want header requestId %q", errorObject["requestId"], requestID)
	}
	normalizedBody := strings.ReplaceAll(body, `"`+requestID+`"`, `"<requestId>"`)
	return notesContractNotFoundSnapshot{
		StatusCode:     resp.StatusCode,
		ContentType:    resp.Header.Get("Content-Type"),
		CacheControl:   resp.Header.Get("Cache-Control"),
		Code:           apierror.CodeNotFound,
		Message:        apierror.MessageNotFound,
		NormalizedBody: normalizedBody,
	}
}

func notesContractAssertStoredUnchanged(t *testing.T, h *integrationHarness, want storedNoteRow) {
	t.Helper()
	if got := countStoredNotes(t, h.Ctx, h.DB, want.id); got != 1 {
		t.Fatalf("stored rows for note %d = %d, want 1", want.id, got)
	}
	after := loadStoredNote(t, h.Ctx, h.DB, want.id)
	if after.id != want.id ||
		after.userID != want.userID ||
		after.title != want.title ||
		after.content != want.content ||
		!after.createdAt.UTC().Equal(want.createdAt.UTC()) ||
		!after.updatedAt.UTC().Equal(want.updatedAt.UTC()) {
		t.Fatalf("note %d changed: before=%+v after=%+v", want.id, want, after)
	}
}

func notesContractMissingNoteID(t *testing.T, h *integrationHarness) int64 {
	t.Helper()
	var maxID int64
	if err := h.DB.QueryRowContext(h.Ctx, `SELECT COALESCE(MAX(id), 0) FROM notes`).Scan(&maxID); err != nil {
		t.Fatalf("query max note id: %v", err)
	}
	candidate := maxID + 1000000
	var count int
	if err := h.DB.QueryRowContext(h.Ctx, `SELECT count(*) FROM notes WHERE id = $1`, candidate).Scan(&count); err != nil {
		t.Fatalf("verify missing note id %d: %v", candidate, err)
	}
	if count != 0 {
		t.Fatalf("candidate missing note id %d already exists", candidate)
	}
	return candidate
}

func TestNotesContractCRUDOwnerHarnessIntegration(t *testing.T) {
	h := newIntegrationHarness(t)
	owner := h.UserA
	ownerID := owner.IDString

	// The seeded owner note is visible in the initial owner-scoped list.
	resp := owner.Client.Do(t, http.MethodGet, "/api/v1/notes", "")
	listData, _ := notesContractAssertSuccess(t, resp, http.StatusOK)
	initialList := notesContractDecodeList(t, listData)
	if len(initialList) != 1 ||
		initialList[0].ID != h.NoteA.IDString ||
		initialList[0].UserID != ownerID ||
		initialList[0].Title != h.NoteA.Title ||
		initialList[0].Content != h.NoteA.Content {
		t.Fatalf("initial owner A list = %+v, want only seeded note %+v", initialList, h.NoteA)
	}

	createTitleRaw := fmt.Sprintf("  [%s] CRUD owner awal  ", h.RunID)
	createTitle := strings.TrimSpace(createTitleRaw)
	createContent := fmt.Sprintf("  [%s] Isi owner awal  ", h.RunID)
	createResp := owner.Client.DoJSON(t, http.MethodPost, "/api/v1/notes", map[string]string{
		"title":   createTitleRaw,
		"content": createContent,
	})
	createData, _ := notesContractAssertSuccess(t, createResp, http.StatusCreated)
	created := notesContractDecodeNote(t, createData)
	if created.UserID != ownerID || created.Title != createTitle || created.Content != createContent {
		t.Fatalf(
			"created note = %+v, want user_id=%q title=%q content=%q",
			created, ownerID, createTitle, createContent,
		)
	}
	if created.ID == h.NoteA.IDString || created.ID == h.NoteB.IDString {
		t.Fatalf("created note id %q collides with seeded fixture ids", created.ID)
	}
	createdID, err := strconv.ParseInt(created.ID, 10, 64)
	if err != nil || createdID <= 0 {
		t.Fatalf("created note id %q invalid: %v", created.ID, err)
	}
	createdAt, err := time.Parse(time.RFC3339Nano, created.CreatedAt)
	if err != nil {
		t.Fatalf("parse created_at: %v", err)
	}
	storedCreated := loadStoredNote(t, h.Ctx, h.DB, createdID)
	if storedCreated.userID != owner.ID ||
		storedCreated.title != createTitle ||
		storedCreated.content != createContent {
		t.Fatalf("stored created note = %+v, want owner=%d title=%q content=%q", storedCreated, owner.ID, createTitle, createContent)
	}

	// List includes the created note, stays owner-scoped, and never shows B.
	resp = owner.Client.Do(t, http.MethodGet, "/api/v1/notes", "")
	listData, _ = notesContractAssertSuccess(t, resp, http.StatusOK)
	list := notesContractDecodeList(t, listData)
	if len(list) != 2 {
		t.Fatalf("owner list len = %d, want 2: %+v", len(list), list)
	}
	for _, item := range list {
		if item.UserID != ownerID {
			t.Fatalf("owner list item user_id = %q, want %q: %+v", item.UserID, ownerID, item)
		}
		if item.ID == h.NoteB.IDString || item.Title == h.NoteB.Title || item.Content == h.NoteB.Content {
			t.Fatalf("owner list leaked user B note: %+v", item)
		}
	}
	listedCreated, ok := notesContractFindNote(list, created.ID)
	if !ok || listedCreated != created {
		t.Fatalf("owner list created note = %+v (found=%v), want %+v", listedCreated, ok, created)
	}

	// Detail returns the persisted created note.
	resp = owner.Client.Do(t, http.MethodGet, "/api/v1/notes/"+created.ID, "")
	detailData, _ := notesContractAssertSuccess(t, resp, http.StatusOK)
	if detail := notesContractDecodeNote(t, detailData); detail != created {
		t.Fatalf("detail = %+v, want %+v", detail, created)
	}

	// Update replaces title/content, preserves identity and created_at, and is
	// readable again through both detail and the list.
	updateTitleRaw := fmt.Sprintf("  [%s] CRUD owner diperbarui  ", h.RunID)
	updateTitle := strings.TrimSpace(updateTitleRaw)
	updateContent := fmt.Sprintf("  [%s] Isi owner diperbarui  ", h.RunID)
	updateResp := owner.Client.DoJSON(t, http.MethodPut, "/api/v1/notes/"+created.ID, map[string]string{
		"title":   updateTitleRaw,
		"content": updateContent,
	})
	updateData, _ := notesContractAssertSuccess(t, updateResp, http.StatusOK)
	updated := notesContractDecodeNote(t, updateData)
	if updated.ID != created.ID ||
		updated.UserID != ownerID ||
		updated.CreatedAt != created.CreatedAt ||
		updated.Title != updateTitle ||
		updated.Content != updateContent {
		t.Fatalf("updated note = %+v, want identity/title/content replacement from %+v", updated, created)
	}
	updatedAt, err := time.Parse(time.RFC3339Nano, updated.UpdatedAt)
	if err != nil {
		t.Fatalf("parse updated_at: %v", err)
	}
	if updatedAt.Before(createdAt) {
		t.Fatalf("updated_at = %v, want not before created_at %v", updatedAt, createdAt)
	}
	resp = owner.Client.Do(t, http.MethodGet, "/api/v1/notes/"+created.ID, "")
	detailData, _ = notesContractAssertSuccess(t, resp, http.StatusOK)
	if detail := notesContractDecodeNote(t, detailData); detail != updated {
		t.Fatalf("detail after update = %+v, want %+v", detail, updated)
	}
	storedUpdated := loadStoredNote(t, h.Ctx, h.DB, createdID)
	if storedUpdated.userID != owner.ID ||
		storedUpdated.title != updateTitle ||
		storedUpdated.content != updateContent ||
		!storedUpdated.createdAt.UTC().Equal(createdAt.UTC()) {
		t.Fatalf("stored updated note = %+v, want owner=%d title=%q content=%q created_at=%v",
			storedUpdated, owner.ID, updateTitle, updateContent, createdAt)
	}
	resp = owner.Client.Do(t, http.MethodGet, "/api/v1/notes", "")
	listData, _ = notesContractAssertSuccess(t, resp, http.StatusOK)
	list = notesContractDecodeList(t, listData)
	listedUpdated, ok := notesContractFindNote(list, created.ID)
	if !ok || listedUpdated != updated {
		t.Fatalf("owner list updated note = %+v (found=%v), want %+v", listedUpdated, ok, updated)
	}

	// Delete returns only the deleted id, removes the row, hides it from the
	// list, and makes the detail return 404.
	deleteResp := owner.Client.Do(t, http.MethodDelete, "/api/v1/notes/"+created.ID, "")
	deleteData, _ := notesContractAssertSuccess(t, deleteResp, http.StatusOK)
	deleteObject, ok := deleteData.(map[string]any)
	if !ok || len(deleteObject) != 1 || deleteObject["id"] != created.ID {
		t.Fatalf("delete data = %#v, want only id %q", deleteData, created.ID)
	}
	if got := countStoredNotes(t, h.Ctx, h.DB, createdID); got != 0 {
		t.Fatalf("stored rows after delete = %d, want 0", got)
	}
	resp = owner.Client.Do(t, http.MethodGet, "/api/v1/notes", "")
	listData, _ = notesContractAssertSuccess(t, resp, http.StatusOK)
	list = notesContractDecodeList(t, listData)
	if len(list) != 1 || list[0].ID != h.NoteA.IDString || list[0].UserID != ownerID {
		t.Fatalf("owner list after delete = %+v, want only seeded note %+v", list, h.NoteA)
	}
	if _, found := notesContractFindNote(list, created.ID); found {
		t.Fatalf("deleted note %q still present in owner list", created.ID)
	}
	resp = owner.Client.Do(t, http.MethodGet, "/api/v1/notes/"+created.ID, "")
	_ = notesContractAssertNotFound(
		t,
		resp,
		updated.Title,
		updated.Content,
		owner.Email,
		strconv.Quote(created.ID),
		strconv.Quote(ownerID),
	)
}

func TestNotesContractOwnershipIsolationHarnessIntegration(t *testing.T) {
	h := newIntegrationHarness(t)
	noteABefore := loadStoredNote(t, h.Ctx, h.DB, h.NoteA.ID)
	noteBBefore := loadStoredNote(t, h.Ctx, h.DB, h.NoteB.ID)

	// Payload fields that try to pick another id/owner must be ignored: the
	// session owner is always the author and B's note is untouched.
	createTitleRaw := fmt.Sprintf("  [%s] Milik sesi A  ", h.RunID)
	createTitle := strings.TrimSpace(createTitleRaw)
	createContent := fmt.Sprintf("[%s] Isi milik sesi A", h.RunID)
	createResp := h.UserA.Client.DoJSON(t, http.MethodPost, "/api/v1/notes", map[string]any{
		"title":   createTitleRaw,
		"content": createContent,
		"id":      h.NoteB.ID,
		"user_id": h.UserB.ID,
	})
	createData, _ := notesContractAssertSuccess(t, createResp, http.StatusCreated)
	created := notesContractDecodeNote(t, createData)
	if created.UserID != h.UserA.IDString {
		t.Fatalf("created user_id = %q, want session owner %q", created.UserID, h.UserA.IDString)
	}
	if created.ID == h.NoteB.IDString || created.ID == h.NoteA.IDString {
		t.Fatalf("created id = %q, want server-generated id distinct from fixtures", created.ID)
	}
	if created.Title != createTitle || created.Content != createContent {
		t.Fatalf("created note = %+v, want title=%q content=%q", created, createTitle, createContent)
	}
	createdID, err := strconv.ParseInt(created.ID, 10, 64)
	if err != nil || createdID <= 0 {
		t.Fatalf("created note id %q invalid: %v", created.ID, err)
	}
	storedCreated := loadStoredNote(t, h.Ctx, h.DB, createdID)
	if storedCreated.userID != h.UserA.ID ||
		storedCreated.title != createTitle ||
		storedCreated.content != createContent {
		t.Fatalf("stored created note = %+v, want owner A %d", storedCreated, h.UserA.ID)
	}
	notesContractAssertStoredUnchanged(t, h, noteABefore)
	notesContractAssertStoredUnchanged(t, h, noteBBefore)

	// List A contains only A's notes; list B contains only B's note.
	resp := h.UserA.Client.Do(t, http.MethodGet, "/api/v1/notes", "")
	listData, _ := notesContractAssertSuccess(t, resp, http.StatusOK)
	listA := notesContractDecodeList(t, listData)
	if len(listA) != 2 {
		t.Fatalf("user A list len = %d, want 2: %+v", len(listA), listA)
	}
	for _, item := range listA {
		if item.UserID != h.UserA.IDString {
			t.Fatalf("user A list item user_id = %q, want %q", item.UserID, h.UserA.IDString)
		}
		if item.ID == h.NoteB.IDString || item.Title == h.NoteB.Title || item.Content == h.NoteB.Content {
			t.Fatalf("user A list leaked user B note: %+v", item)
		}
	}
	if got, ok := notesContractFindNote(listA, created.ID); !ok || got != created {
		t.Fatalf("user A list created note = %+v (found=%v), want %+v", got, ok, created)
	}
	if got, ok := notesContractFindNote(listA, h.NoteA.IDString); !ok || got.Title != h.NoteA.Title || got.Content != h.NoteA.Content {
		t.Fatalf("user A list seeded note = %+v (found=%v), want %+v", got, ok, h.NoteA)
	}

	resp = h.UserB.Client.Do(t, http.MethodGet, "/api/v1/notes", "")
	listData, _ = notesContractAssertSuccess(t, resp, http.StatusOK)
	listB := notesContractDecodeList(t, listData)
	if len(listB) != 1 {
		t.Fatalf("user B list len = %d, want 1: %+v", len(listB), listB)
	}
	if listB[0].ID != h.NoteB.IDString ||
		listB[0].UserID != h.UserB.IDString ||
		listB[0].Title != h.NoteB.Title ||
		listB[0].Content != h.NoteB.Content {
		t.Fatalf("user B list = %+v, want only %+v", listB, h.NoteB)
	}
	if _, found := notesContractFindNote(listB, created.ID); found {
		t.Fatalf("user B list leaked user A note %q", created.ID)
	}
	if _, found := notesContractFindNote(listB, h.NoteA.IDString); found {
		t.Fatalf("user B list leaked seeded user A note %q", h.NoteA.IDString)
	}

	// A's update payload also references B; ownership stays with A and B's
	// stored row remains byte-for-byte unchanged (including timestamps).
	updateTitleRaw := fmt.Sprintf("  [%s] Milik sesi A diperbarui  ", h.RunID)
	updateTitle := strings.TrimSpace(updateTitleRaw)
	updateContent := fmt.Sprintf("[%s] Isi baru milik sesi A", h.RunID)
	updateResp := h.UserA.Client.DoJSON(t, http.MethodPut, "/api/v1/notes/"+created.ID, map[string]any{
		"title":   updateTitleRaw,
		"content": updateContent,
		"id":      h.NoteB.ID,
		"user_id": h.UserB.ID,
	})
	updateData, _ := notesContractAssertSuccess(t, updateResp, http.StatusOK)
	updated := notesContractDecodeNote(t, updateData)
	if updated.ID != created.ID ||
		updated.UserID != h.UserA.IDString ||
		updated.Title != updateTitle ||
		updated.Content != updateContent {
		t.Fatalf("updated note = %+v, want id=%q owner=%q title=%q content=%q",
			updated, created.ID, h.UserA.IDString, updateTitle, updateContent)
	}
	storedUpdated := loadStoredNote(t, h.Ctx, h.DB, createdID)
	if storedUpdated.userID != h.UserA.ID ||
		storedUpdated.title != updateTitle ||
		storedUpdated.content != updateContent {
		t.Fatalf("stored updated note = %+v, want owner A %d title=%q content=%q",
			storedUpdated, h.UserA.ID, updateTitle, updateContent)
	}
	notesContractAssertStoredUnchanged(t, h, noteABefore)
	notesContractAssertStoredUnchanged(t, h, noteBBefore)

	// B still reads its own note with the original title and content.
	resp = h.UserB.Client.Do(t, http.MethodGet, "/api/v1/notes/"+h.NoteB.IDString, "")
	detailData, _ := notesContractAssertSuccess(t, resp, http.StatusOK)
	gotB := notesContractDecodeNote(t, detailData)
	if gotB.ID != h.NoteB.IDString ||
		gotB.UserID != h.UserB.IDString ||
		gotB.Title != h.NoteB.Title ||
		gotB.Content != h.NoteB.Content {
		t.Fatalf("user B note after A spoof attempts = %+v, want %+v", gotB, h.NoteB)
	}
}

func TestNotesContractIDORForeignUserHarnessIntegration(t *testing.T) {
	h := newIntegrationHarness(t)
	noteABefore := loadStoredNote(t, h.Ctx, h.DB, h.NoteA.ID)

	// Baseline: A's seeded note is readable by A with the original values.
	ownerResp := h.UserA.Client.Do(t, http.MethodGet, "/api/v1/notes/"+h.NoteA.IDString, "")
	ownerData, _ := notesContractAssertSuccess(t, ownerResp, http.StatusOK)
	ownerBefore := notesContractDecodeNote(t, ownerData)
	if ownerBefore.ID != h.NoteA.IDString ||
		ownerBefore.UserID != h.UserA.IDString ||
		ownerBefore.Title != h.NoteA.Title ||
		ownerBefore.Content != h.NoteA.Content {
		t.Fatalf("owner baseline detail = %+v, want %+v", ownerBefore, h.NoteA)
	}

	attackTitle := fmt.Sprintf("[%s] IDOR update attempt", h.RunID)
	attackContent := fmt.Sprintf("[%s] konten IDOR tidak boleh menimpa", h.RunID)
	forbidden := []string{
		h.NoteA.Title,
		h.NoteA.Content,
		h.UserA.Email,
		h.UserB.Email,
		strconv.Quote(h.NoteA.IDString),
		strconv.Quote(h.UserA.IDString),
	}

	// B's detail request on A's note is a uniform 404 and changes nothing.
	resp := h.UserB.Client.Do(t, http.MethodGet, "/api/v1/notes/"+h.NoteA.IDString, "")
	_ = notesContractAssertNotFound(t, resp, forbidden...)
	notesContractAssertStoredUnchanged(t, h, noteABefore)

	// B's update request on A's note is rejected and changes nothing.
	resp = h.UserB.Client.DoJSON(t, http.MethodPut, "/api/v1/notes/"+h.NoteA.IDString, map[string]string{
		"title":   attackTitle,
		"content": attackContent,
	})
	_ = notesContractAssertNotFound(t, resp, append(forbidden, attackTitle, attackContent)...)
	notesContractAssertStoredUnchanged(t, h, noteABefore)

	// B's delete request on A's note is rejected and changes nothing.
	resp = h.UserB.Client.Do(t, http.MethodDelete, "/api/v1/notes/"+h.NoteA.IDString, "")
	_ = notesContractAssertNotFound(t, resp, forbidden...)
	notesContractAssertStoredUnchanged(t, h, noteABefore)

	// A still reads the original title and content after all failed IDOR
	// attempts.
	ownerResp = h.UserA.Client.Do(t, http.MethodGet, "/api/v1/notes/"+h.NoteA.IDString, "")
	ownerData, _ = notesContractAssertSuccess(t, ownerResp, http.StatusOK)
	ownerAfter := notesContractDecodeNote(t, ownerData)
	if ownerAfter != ownerBefore {
		t.Fatalf("owner note after IDOR attempts = %+v, want unchanged %+v", ownerAfter, ownerBefore)
	}
	if ownerAfter.Title != h.NoteA.Title || ownerAfter.Content != h.NoteA.Content {
		t.Fatalf("owner note title/content changed: %+v", ownerAfter)
	}
}

func TestNotesContractUniformNotFoundHarnessIntegration(t *testing.T) {
	h := newIntegrationHarness(t)
	noteABefore := loadStoredNote(t, h.Ctx, h.DB, h.NoteA.ID)
	noteBBefore := loadStoredNote(t, h.Ctx, h.DB, h.NoteB.ID)
	missingID := notesContractMissingNoteID(t, h)
	missingIDString := strconv.FormatInt(missingID, 10)

	attackTitle := fmt.Sprintf("[%s] uniform 404 payload title", h.RunID)
	attackContent := fmt.Sprintf("[%s] uniform 404 payload content", h.RunID)
	forbidden := []string{
		h.NoteA.Title,
		h.NoteA.Content,
		h.NoteB.Title,
		h.NoteB.Content,
		attackTitle,
		attackContent,
		h.UserA.Email,
		h.UserB.Email,
		strconv.Quote(h.NoteA.IDString),
		strconv.Quote(h.NoteB.IDString),
		strconv.Quote(h.UserA.IDString),
		strconv.Quote(h.UserB.IDString),
		strconv.Quote(missingIDString),
	}

	var baseline notesContractNotFoundSnapshot
	haveBaseline := false
	compare := func(label string, snapshot notesContractNotFoundSnapshot) {
		t.Helper()
		if !haveBaseline {
			baseline = snapshot
			haveBaseline = true
			return
		}
		if snapshot != baseline {
			t.Fatalf("%s 404 differs:\n got=%+v\nwant=%+v", label, snapshot, baseline)
		}
	}

	foreignTarget := "/api/v1/notes/" + h.NoteA.IDString
	missingTarget := "/api/v1/notes/" + missingIDString
	methods := []struct {
		name   string
		method string
		body   map[string]string
	}{
		{name: "GET", method: http.MethodGet},
		{name: "PUT", method: http.MethodPut, body: map[string]string{"title": attackTitle, "content": attackContent}},
		{name: "DELETE", method: http.MethodDelete},
	}
	for _, methodCase := range methods {
		requests := []struct {
			label  string
			client *integrationClient
			target string
		}{
			{label: "foreign note by B", client: h.UserB.Client, target: foreignTarget},
			{label: "missing id by B", client: h.UserB.Client, target: missingTarget},
			{label: "missing id by A", client: h.UserA.Client, target: missingTarget},
		}
		for _, requestCase := range requests {
			var resp *integrationResponse
			if methodCase.body != nil {
				resp = requestCase.client.DoJSON(t, methodCase.method, requestCase.target, methodCase.body)
			} else {
				resp = requestCase.client.Do(t, methodCase.method, requestCase.target, "")
			}
			snapshot := notesContractAssertNotFound(t, resp, forbidden...)
			if snapshot.StatusCode != http.StatusNotFound ||
				snapshot.ContentType != "application/json" ||
				snapshot.Code != apierror.CodeNotFound ||
				snapshot.Message != apierror.MessageNotFound {
				t.Fatalf("%s %s 404 contract fields = %+v", methodCase.name, requestCase.label, snapshot)
			}
			compare(methodCase.name+" "+requestCase.label, snapshot)
		}
	}
	if !haveBaseline {
		t.Fatal("no 404 snapshots compared")
	}

	notesContractAssertStoredUnchanged(t, h, noteABefore)
	notesContractAssertStoredUnchanged(t, h, noteBBefore)
}
