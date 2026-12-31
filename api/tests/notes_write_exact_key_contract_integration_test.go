package tests

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"peo.local/app/internal/notes"
)

// TestNotesWriteExactLowercaseKeysContractIntegration enforces the F-003
// contract: note create and update only accept the exact lowercase top-level
// keys "title" and "content". Case-mismatched variants (Title, CONTENT, mixed)
// must return the standard 400 VALIDATION_ERROR envelope without creating or
// mutating any note, while unknown non-colliding fields stay ignored and valid
// lowercase payloads still succeed.
func TestNotesWriteExactLowercaseKeysContractIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := newNotesReadTestRouter(ctx, db)
	repo := notes.NewPostgresStore(db)

	owner := createNotesTestUser(t, ctx, db, "notes.write.exact")
	token, _ := createNotesReadTestSession(t, ctx, db, owner.ID, time.Now().UTC().Add(time.Hour))

	baseline, err := repo.Create(ctx, owner.ID, "Baseline", "isi baseline")
	if err != nil {
		t.Fatalf("create baseline note: %v", err)
	}
	baselineRow := loadStoredNote(t, ctx, db, baseline.ID)

	countOwnerNotes := func() int {
		t.Helper()
		var count int
		if err := db.QueryRowContext(ctx, `SELECT count(*) FROM notes WHERE user_id = $1`, owner.ID).Scan(&count); err != nil {
			t.Fatalf("count owner notes: %v", err)
		}
		return count
	}
	beforeCount := countOwnerNotes()

	invalidCreateBodies := []struct {
		name string
		body string
	}{
		{name: "Title capitalized", body: `{"Title":"Judul","content":"Isi"}`},
		{name: "CONTENT uppercase", body: `{"title":"Judul","CONTENT":"Isi"}`},
		{name: "mixed case keys", body: `{"TiTlE":"Judul","CoNtEnT":"Isi"}`},
		{name: "both keys uppercase", body: `{"TITLE":"Judul","CONTENT":"Isi"}`},
		{name: "mixed case title with lowercase content", body: `{"TiTlE":"Judul","content":"Isi"}`},
	}
	for _, tc := range invalidCreateBodies {
		t.Run("create rejects "+tc.name, func(t *testing.T) {
			rec := performNotesWriteRequest(router, http.MethodPost, "/api/v1/notes", token, true, tc.body)
			assertNotesWriteValidationError(t, rec, "Judul", "Isi")
			if got := countOwnerNotes(); got != beforeCount {
				t.Fatalf("owner note count after rejected create = %d, want %d", got, beforeCount)
			}
		})
	}

	target := fmt.Sprintf("/api/v1/notes/%d", baseline.ID)
	invalidUpdateBodies := []struct {
		name string
		body string
	}{
		{name: "Title capitalized", body: `{"Title":"Diubah","content":"Diubah isi"}`},
		{name: "CONTENT uppercase", body: `{"title":"Diubah","CONTENT":"Diubah isi"}`},
		{name: "mixed case keys", body: `{"TiTlE":"Diubah","CoNtEnT":"Diubah isi"}`},
		{name: "both keys uppercase", body: `{"TITLE":"Diubah","CONTENT":"Diubah isi"}`},
		{name: "mixed case title with lowercase content", body: `{"TiTlE":"Diubah","content":"Diubah isi"}`},
	}
	for _, method := range []string{http.MethodPut, http.MethodPatch} {
		for _, tc := range invalidUpdateBodies {
			t.Run(method+" rejects "+tc.name, func(t *testing.T) {
				rec := performNotesWriteRequest(router, method, target, token, true, tc.body)
				assertNotesWriteValidationError(t, rec, "Diubah isi")
				after := loadStoredNote(t, ctx, db, baseline.ID)
				if after.userID != baselineRow.userID ||
					after.title != baselineRow.title ||
					after.content != baselineRow.content ||
					!after.createdAt.UTC().Equal(baselineRow.createdAt.UTC()) ||
					!after.updatedAt.UTC().Equal(baselineRow.updatedAt.UTC()) {
					t.Fatalf("note changed after rejected update: before=%+v after=%+v", baselineRow, after)
				}
				if got := countOwnerNotes(); got != beforeCount {
					t.Fatalf("owner note count after rejected update = %d, want %d", got, beforeCount)
				}
			})
		}
	}

	// Exact lowercase keys plus ignored unknown fields still create and update.
	createRec := performNotesWriteRequest(
		router,
		http.MethodPost,
		"/api/v1/notes",
		token,
		true,
		`{"title":"  Judul Valid  ","content":" Isi valid ","id":999,"user_id":123,"extra":{"nested":true}}`,
	)
	created, _ := assertNotesWriteSuccessNote(t, createRec, http.StatusCreated)
	if created.Title != "Judul Valid" || created.Content != " Isi valid " || created.UserID != fmt.Sprintf("%d", owner.ID) {
		t.Fatalf("created note = %+v, want trimmed title, verbatim content, session owner", created)
	}
	if got := countOwnerNotes(); got != beforeCount+1 {
		t.Fatalf("owner note count after valid create = %d, want %d", got, beforeCount+1)
	}

	updateRec := performNotesWriteRequest(
		router,
		http.MethodPut,
		target,
		token,
		true,
		`{"title":"  Judul Baru  ","content":" Isi baru ","id":999,"user_id":123}`,
	)
	updated, _ := assertNotesWriteSuccessNote(t, updateRec, http.StatusOK)
	if updated.ID != fmt.Sprintf("%d", baseline.ID) || updated.Title != "Judul Baru" || updated.Content != " Isi baru " {
		t.Fatalf("updated note = %+v, want id %d with trimmed title and verbatim content", updated, baseline.ID)
	}
}
