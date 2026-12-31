package tests

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"peo.local/app/internal/apierror"
	"peo.local/app/internal/notes"
)

// TestNotesPathIDInt64BoundaryContractIntegration enforces the finalized
// OpenAPI int64 boundary for the {id} path parameter across GET, PUT, PATCH,
// and DELETE. The maximum valid int64 that does not exist must produce the
// opaque 404 NOT_FOUND envelope, while values outside int64 (max+1 and the
// 20-digit 99999999999999999999) must produce the uniform 400 VALIDATION_ERROR
// envelope with details.id and without mutating stored notes.
func TestNotesPathIDInt64BoundaryContractIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := newNotesReadTestRouter(ctx, db)
	repo := notes.NewPostgresStore(db)

	owner := createNotesTestUser(t, ctx, db, "notes.id.int64.owner")
	token, _ := createNotesReadTestSession(t, ctx, db, owner.ID, time.Now().UTC().Add(time.Hour))
	baseline, err := repo.Create(ctx, owner.ID, "Baseline", "isi baseline")
	if err != nil {
		t.Fatalf("create baseline note: %v", err)
	}
	beforeRow := loadStoredNote(t, ctx, db, baseline.ID)

	const (
		maxInt64          = "9223372036854775807"
		overflowMaxPlus1  = "9223372036854775808"
		overflowLongValue = "99999999999999999999"
	)

	operations := []struct {
		name   string
		method string
		body   string
	}{
		{name: "get", method: http.MethodGet},
		{name: "put", method: http.MethodPut, body: `{"title":"Judul","content":"Isi"}`},
		{name: "patch", method: http.MethodPatch, body: `{"title":"Judul","content":"Isi"}`},
		{name: "delete", method: http.MethodDelete},
	}

	// The maximum positive int64 is syntactically valid. No note has that id
	// in the isolated database, so every operation must produce the identical
	// opaque 404 NOT_FOUND envelope with no data or details leakage.
	var baseline404 string
	for _, op := range operations {
		t.Run("max int64 "+op.name, func(t *testing.T) {
			rec := performNotesWriteRequest(router, op.method, "/api/v1/notes/"+maxInt64, token, true, op.body)
			normalized := notesSuiteAssertNotFound(t, rec, beforeRow.title, beforeRow.content, maxInt64)
			if baseline404 == "" {
				baseline404 = normalized
			} else if normalized != baseline404 {
				t.Fatalf("max int64 404 differs: got %s, want %s", normalized, baseline404)
			}
		})
	}

	// Values above int64 must fail ID parsing before any lookup or mutation
	// with the standard 400 envelope and a uniform safe details.id message.
	var baselineDetail string
	for _, overflowID := range []string{overflowMaxPlus1, overflowLongValue} {
		for _, op := range operations {
			t.Run("overflow "+overflowID+" "+op.name, func(t *testing.T) {
				rec := performNotesWriteRequest(router, op.method, "/api/v1/notes/"+overflowID, token, true, op.body)
				notesSuiteAssertValidationError(t, rec, beforeRow.title, beforeRow.content, overflowID)

				envelope := decodeRegisterJSON(t, rec.Body.Bytes())
				errorObject, ok := envelope["error"].(map[string]any)
				if !ok {
					t.Fatalf("400 missing error object: %s", rec.Body.String())
				}
				if errorObject["code"] != apierror.CodeValidationError ||
					errorObject["message"] != apierror.MessageValidationError {
					t.Fatalf("400 error = %#v", errorObject)
				}
				details, ok := errorObject["details"].(map[string]any)
				if !ok || len(details) != 1 {
					t.Fatalf("400 details = %#v, want only field id", errorObject["details"])
				}
				message, ok := details[notes.FieldID].(string)
				if !ok || strings.TrimSpace(message) == "" {
					t.Fatalf("400 details.id = %#v, want non-empty safe message", details[notes.FieldID])
				}
				if baselineDetail == "" {
					baselineDetail = message
				} else if message != baselineDetail {
					t.Fatalf("400 details.id = %q, want uniform %q", message, baselineDetail)
				}
			})
		}
	}

	// Leading zeros are accepted for valid positive int64 values and normalize
	// to the same note, matching the documented handler behavior.
	leadingZeroTarget := fmt.Sprintf("/api/v1/notes/000%d", beforeRow.id)
	leadingZeroRec := performNotesWriteRequest(router, http.MethodGet, leadingZeroTarget, token, true, "")
	leadingZeroData := notesSuiteAssertSuccessData(t, leadingZeroRec, http.StatusOK)
	if got := decodeNotesReadNote(t, leadingZeroData); got.ID != strconv.FormatInt(baseline.ID, 10) {
		t.Fatalf("leading-zero detail id = %q, want %q", got.ID, strconv.FormatInt(baseline.ID, 10))
	}

	// Failed boundary requests must not mutate the existing owner note.
	afterRow := loadStoredNote(t, ctx, db, baseline.ID)
	if afterRow.id != beforeRow.id ||
		afterRow.userID != beforeRow.userID ||
		afterRow.title != beforeRow.title ||
		afterRow.content != beforeRow.content ||
		!afterRow.createdAt.UTC().Equal(beforeRow.createdAt.UTC()) ||
		!afterRow.updatedAt.UTC().Equal(beforeRow.updatedAt.UTC()) {
		t.Fatalf("baseline note changed after boundary requests: before=%+v after=%+v", beforeRow, afterRow)
	}
}
