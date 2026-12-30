package tests

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"
	"time"

	"peo.local/app/internal/notes"
	"peo.local/app/internal/store"
)

type storedNoteRow struct {
	id        int64
	userID    int64
	title     string
	content   string
	createdAt time.Time
	updatedAt time.Time
}

func createNotesTestUser(t *testing.T, ctx context.Context, db *sql.DB, label string) store.User {
	t.Helper()
	user, err := store.New(db).CreateUser(
		ctx,
		label+"."+randomSuffix(t)+"@example.com",
		"hash-notes-"+label,
	)
	if err != nil {
		t.Fatalf("create notes test user: %v", err)
	}
	cleanupUserByID(t, db, user.ID)
	return user
}

func loadStoredNote(t *testing.T, ctx context.Context, db *sql.DB, noteID int64) storedNoteRow {
	t.Helper()
	var row storedNoteRow
	err := db.QueryRowContext(ctx, `
		SELECT id, user_id, title, content, created_at, updated_at
		FROM notes
		WHERE id = $1`, noteID).Scan(
		&row.id,
		&row.userID,
		&row.title,
		&row.content,
		&row.createdAt,
		&row.updatedAt,
	)
	if err != nil {
		t.Fatalf("load stored note %d: %v", noteID, err)
	}
	return row
}

func countStoredNotes(t *testing.T, ctx context.Context, db *sql.DB, noteID int64) int {
	t.Helper()
	var count int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM notes WHERE id = $1`, noteID).Scan(&count); err != nil {
		t.Fatalf("count stored note %d: %v", noteID, err)
	}
	return count
}

func TestNotesRepositoryCreateListGetUpdateDeleteIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	repo := notes.NewPostgresStore(db)
	var _ notes.Store = repo
	owner := createNotesTestUser(t, ctx, db, "notes.crud.owner")

	empty, err := repo.List(ctx, owner.ID)
	if err != nil {
		t.Fatalf("List() empty error = %v", err)
	}
	if empty == nil {
		t.Fatal("List() on empty result must return a non-nil empty slice")
	}
	if len(empty) != 0 {
		t.Fatalf("List() empty len = %d, want 0", len(empty))
	}

	title := `Judul "kutip" O'Brien; DROP TABLE notes;--`
	content := "Isi 'pertama'\nbaris dua"
	created, err := repo.Create(ctx, owner.ID, title, content)
	if err != nil {
		t.Fatalf("Create() error = %v", err)
	}
	if created.ID <= 0 {
		t.Fatalf("Create() id = %d, want > 0", created.ID)
	}
	if created.UserID != owner.ID {
		t.Fatalf("Create() user_id = %d, want %d", created.UserID, owner.ID)
	}
	if created.Title != title || created.Content != content {
		t.Fatalf("Create() title/content = (%q, %q), want (%q, %q)", created.Title, created.Content, title, content)
	}
	if created.CreatedAt.IsZero() || created.UpdatedAt.IsZero() {
		t.Fatalf("Create() timestamps = (%v, %v), want non-zero", created.CreatedAt, created.UpdatedAt)
	}

	stored := loadStoredNote(t, ctx, db, created.ID)
	if stored.userID != owner.ID || stored.title != title || stored.content != content {
		t.Fatalf("stored note = %+v, want owner=%d title=%q content=%q", stored, owner.ID, title, content)
	}
	if !stored.createdAt.UTC().Equal(created.CreatedAt) || !stored.updatedAt.UTC().Equal(created.UpdatedAt) {
		t.Fatalf("stored timestamps = (%v, %v), want (%v, %v)", stored.createdAt, stored.updatedAt, created.CreatedAt, created.UpdatedAt)
	}

	emptyContent, err := repo.Create(ctx, owner.ID, "Judul kosong", "")
	if err != nil {
		t.Fatalf("Create() with empty content error = %v", err)
	}
	if emptyContent.Content != "" {
		t.Fatalf("Create() empty content = %q, want empty string", emptyContent.Content)
	}
	if storedEmpty := loadStoredNote(t, ctx, db, emptyContent.ID); storedEmpty.content != "" || storedEmpty.userID != owner.ID {
		t.Fatalf("stored empty-content note = %+v, want empty content owned by %d", storedEmpty, owner.ID)
	}

	// Pin updated_at to an old deterministic value so Update() must move it.
	if _, err := db.ExecContext(ctx, `
		UPDATE notes
		SET updated_at = TIMESTAMPTZ '2000-01-01 00:00:00+00'
		WHERE id = $1`, created.ID); err != nil {
		t.Fatalf("pin updated_at: %v", err)
	}

	updated, err := repo.Update(ctx, owner.ID, created.ID, "Judul baru", "")
	if err != nil {
		t.Fatalf("Update() error = %v", err)
	}
	if updated.ID != created.ID || updated.UserID != owner.ID {
		t.Fatalf("Update() identity = (%d, %d), want (%d, %d)", updated.ID, updated.UserID, created.ID, owner.ID)
	}
	if !updated.CreatedAt.Equal(created.CreatedAt) {
		t.Fatalf("Update() created_at = %v, want unchanged %v", updated.CreatedAt, created.CreatedAt)
	}
	if !updated.UpdatedAt.After(time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("Update() updated_at = %v, want refreshed after pinned timestamp", updated.UpdatedAt)
	}
	if updated.Title != "Judul baru" || updated.Content != "" {
		t.Fatalf("Update() title/content = (%q, %q), want (%q, %q)", updated.Title, updated.Content, "Judul baru", "")
	}
	storedUpdated := loadStoredNote(t, ctx, db, created.ID)
	if storedUpdated.title != "Judul baru" || storedUpdated.content != "" || storedUpdated.userID != owner.ID {
		t.Fatalf("stored updated note = %+v, want updated title/content and owner %d", storedUpdated, owner.ID)
	}
	if !storedUpdated.updatedAt.UTC().Equal(updated.UpdatedAt) {
		t.Fatalf("stored updated_at = %v, want %v", storedUpdated.updatedAt, updated.UpdatedAt)
	}

	got, err := repo.Get(ctx, owner.ID, created.ID)
	if err != nil {
		t.Fatalf("Get() error = %v", err)
	}
	if got != updated {
		t.Fatalf("Get() = %+v, want %+v", got, updated)
	}

	const missingNoteID int64 = 999999999
	for _, tc := range []struct {
		name string
		run  func() error
	}{
		{name: "get missing", run: func() error {
			_, err := repo.Get(ctx, owner.ID, missingNoteID)
			return err
		}},
		{name: "update missing", run: func() error {
			_, err := repo.Update(ctx, owner.ID, missingNoteID, "X", "Y")
			return err
		}},
		{name: "delete missing", run: func() error {
			_, err := repo.Delete(ctx, owner.ID, missingNoteID)
			return err
		}},
	} {
		if err := tc.run(); !errors.Is(err, notes.ErrNotFound) {
			t.Fatalf("%s error = %v, want ErrNotFound", tc.name, err)
		}
	}

	// Unknown owner on create maps to a generic internal error without leaking
	// SQL or constraint details.
	_, err = repo.Create(ctx, missingNoteID, "Tanpa pemilik", "")
	if !errors.Is(err, notes.ErrInternal) {
		t.Fatalf("Create() unknown user error = %v, want ErrInternal", err)
	}
	for _, leaked := range []string{"notes_user_id_fkey", "23503", "insert into", "sql"} {
		if strings.Contains(strings.ToLower(err.Error()), leaked) {
			t.Fatalf("Create() unknown user error %q leaks %q", err, leaked)
		}
	}

	deletedID, err := repo.Delete(ctx, owner.ID, created.ID)
	if err != nil {
		t.Fatalf("Delete() error = %v", err)
	}
	if deletedID != created.ID {
		t.Fatalf("Delete() id = %d, want %d", deletedID, created.ID)
	}
	if remaining := countStoredNotes(t, ctx, db, created.ID); remaining != 0 {
		t.Fatalf("stored rows after Delete() = %d, want 0", remaining)
	}
	if _, err := repo.Get(ctx, owner.ID, created.ID); !errors.Is(err, notes.ErrNotFound) {
		t.Fatalf("Get() after delete error = %v, want ErrNotFound", err)
	}
	if _, err := repo.Update(ctx, owner.ID, created.ID, "Lagi", "Lagi"); !errors.Is(err, notes.ErrNotFound) {
		t.Fatalf("Update() after delete error = %v, want ErrNotFound", err)
	}
	if _, err := repo.Delete(ctx, owner.ID, created.ID); !errors.Is(err, notes.ErrNotFound) {
		t.Fatalf("Delete() repeated error = %v, want ErrNotFound", err)
	}
}

func TestNotesRepositoryListOrderAndIsolationIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	repo := notes.NewPostgresStore(db)
	owner := createNotesTestUser(t, ctx, db, "notes.list.owner")
	other := createNotesTestUser(t, ctx, db, "notes.list.other")
	third := createNotesTestUser(t, ctx, db, "notes.list.third")

	mustCreate := func(userID int64, title string) notes.Note {
		t.Helper()
		note, err := repo.Create(ctx, userID, title, "content-"+title)
		if err != nil {
			t.Fatalf("Create(%q) error = %v", title, err)
		}
		return note
	}

	n1 := mustCreate(owner.ID, "n1")
	n2 := mustCreate(owner.ID, "n2")
	n3 := mustCreate(owner.ID, "n3")
	n4 := mustCreate(owner.ID, "n4")
	n5 := mustCreate(owner.ID, "n5")
	otherNote := mustCreate(other.ID, "other")

	t1 := time.Date(2025, 1, 1, 10, 0, 0, 0, time.UTC)
	t2 := time.Date(2025, 1, 1, 12, 0, 0, 0, time.UTC)
	t3 := time.Date(2025, 1, 1, 11, 0, 0, 0, time.UTC)
	t4 := time.Date(2025, 1, 1, 9, 0, 0, 0, time.UTC)
	for _, assignment := range []struct {
		id int64
		at time.Time
	}{
		{id: n1.ID, at: t1},
		{id: n2.ID, at: t2},
		{id: n3.ID, at: t3},
		{id: n4.ID, at: t2},
		{id: n5.ID, at: t4},
		{id: otherNote.ID, at: time.Date(2030, 1, 1, 0, 0, 0, 0, time.UTC)},
	} {
		if _, err := db.ExecContext(ctx, `UPDATE notes SET updated_at = $2 WHERE id = $1`, assignment.id, assignment.at); err != nil {
			t.Fatalf("set updated_at for note %d: %v", assignment.id, err)
		}
	}

	ownerNotes, err := repo.List(ctx, owner.ID)
	if err != nil {
		t.Fatalf("List(owner) error = %v", err)
	}
	wantOwnerOrder := []int64{n4.ID, n2.ID, n3.ID, n1.ID, n5.ID}
	if len(ownerNotes) != len(wantOwnerOrder) {
		t.Fatalf("List(owner) len = %d, want %d: %+v", len(ownerNotes), len(wantOwnerOrder), ownerNotes)
	}
	for i, wantID := range wantOwnerOrder {
		if ownerNotes[i].ID != wantID {
			t.Fatalf("List(owner)[%d].ID = %d, want %d (full order %+v)", i, ownerNotes[i].ID, wantID, ownerNotes)
		}
		if ownerNotes[i].UserID != owner.ID {
			t.Fatalf("List(owner)[%d].UserID = %d, want %d", i, ownerNotes[i].UserID, owner.ID)
		}
	}

	otherNotes, err := repo.List(ctx, other.ID)
	if err != nil {
		t.Fatalf("List(other) error = %v", err)
	}
	if len(otherNotes) != 1 || otherNotes[0].ID != otherNote.ID || otherNotes[0].UserID != other.ID {
		t.Fatalf("List(other) = %+v, want only note %d", otherNotes, otherNote.ID)
	}

	thirdNotes, err := repo.List(ctx, third.ID)
	if err != nil {
		t.Fatalf("List(third) error = %v", err)
	}
	if thirdNotes == nil || len(thirdNotes) != 0 {
		t.Fatalf("List(third) = %#v, want non-nil empty slice", thirdNotes)
	}
}

func TestNotesRepositoryOwnershipIsolationIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	repo := notes.NewPostgresStore(db)
	owner := createNotesTestUser(t, ctx, db, "notes.iso.owner")
	other := createNotesTestUser(t, ctx, db, "notes.iso.other")

	ownerNote, err := repo.Create(ctx, owner.ID, "Milik owner", "rahasia owner")
	if err != nil {
		t.Fatalf("Create() owner note error = %v", err)
	}
	otherNote, err := repo.Create(ctx, other.ID, "Milik other", "rahasia other")
	if err != nil {
		t.Fatalf("Create() other note error = %v", err)
	}

	if stored := loadStoredNote(t, ctx, db, ownerNote.ID); stored.userID != owner.ID {
		t.Fatalf("owner note stored user_id = %d, want %d", stored.userID, owner.ID)
	}
	if stored := loadStoredNote(t, ctx, db, otherNote.ID); stored.userID != other.ID {
		t.Fatalf("other note stored user_id = %d, want %d", stored.userID, other.ID)
	}

	beforeWrongUpdate := loadStoredNote(t, ctx, db, ownerNote.ID)
	if _, err := repo.Get(ctx, other.ID, ownerNote.ID); !errors.Is(err, notes.ErrNotFound) {
		t.Fatalf("Get() other user's note error = %v, want ErrNotFound", err)
	}
	if _, err := repo.Update(ctx, other.ID, ownerNote.ID, "Dibajak", "diubah"); !errors.Is(err, notes.ErrNotFound) {
		t.Fatalf("Update() other user's note error = %v, want ErrNotFound", err)
	}
	if _, err := repo.Delete(ctx, other.ID, ownerNote.ID); !errors.Is(err, notes.ErrNotFound) {
		t.Fatalf("Delete() other user's note error = %v, want ErrNotFound", err)
	}

	afterWrongMutations := loadStoredNote(t, ctx, db, ownerNote.ID)
	if afterWrongMutations.userID != owner.ID ||
		afterWrongMutations.title != beforeWrongUpdate.title ||
		afterWrongMutations.content != beforeWrongUpdate.content ||
		!afterWrongMutations.updatedAt.Equal(beforeWrongUpdate.updatedAt) {
		t.Fatalf("owner note changed by other user: before=%+v after=%+v", beforeWrongUpdate, afterWrongMutations)
	}
	if remaining := countStoredNotes(t, ctx, db, ownerNote.ID); remaining != 1 {
		t.Fatalf("owner note rows after wrong-user delete = %d, want 1", remaining)
	}

	// Missing IDs and notes owned by another user produce the same sentinel.
	_, missingErr := repo.Get(ctx, other.ID, 999999999)
	_, foreignErr := repo.Get(ctx, other.ID, ownerNote.ID)
	if !errors.Is(missingErr, notes.ErrNotFound) || !errors.Is(foreignErr, notes.ErrNotFound) {
		t.Fatalf("not-found errors = (%v, %v), want both ErrNotFound", missingErr, foreignErr)
	}
	if missingErr.Error() != foreignErr.Error() {
		t.Fatalf("not-found messages differ: %q vs %q", missingErr.Error(), foreignErr.Error())
	}

	// The owner can still read the untouched note, while attempts by the owner
	// against the other user's note also fail without mutating it.
	if got, err := repo.Get(ctx, owner.ID, ownerNote.ID); err != nil {
		t.Fatalf("Get() owner's note error = %v", err)
	} else if got != ownerNote {
		t.Fatalf("Get() owner's note = %+v, want %+v", got, ownerNote)
	}

	beforeOtherMutations := loadStoredNote(t, ctx, db, otherNote.ID)
	if _, err := repo.Update(ctx, owner.ID, otherNote.ID, "Dibajak", "diubah"); !errors.Is(err, notes.ErrNotFound) {
		t.Fatalf("Update() owner against other note error = %v, want ErrNotFound", err)
	}
	if _, err := repo.Delete(ctx, owner.ID, otherNote.ID); !errors.Is(err, notes.ErrNotFound) {
		t.Fatalf("Delete() owner against other note error = %v, want ErrNotFound", err)
	}
	afterOtherMutations := loadStoredNote(t, ctx, db, otherNote.ID)
	if afterOtherMutations.userID != other.ID ||
		afterOtherMutations.title != beforeOtherMutations.title ||
		afterOtherMutations.content != beforeOtherMutations.content ||
		!afterOtherMutations.updatedAt.Equal(beforeOtherMutations.updatedAt) {
		t.Fatalf("other note changed by owner: before=%+v after=%+v", beforeOtherMutations, afterOtherMutations)
	}

	deletedID, err := repo.Delete(ctx, owner.ID, ownerNote.ID)
	if err != nil {
		t.Fatalf("Delete() owner's note error = %v", err)
	}
	if deletedID != ownerNote.ID {
		t.Fatalf("Delete() owner's note id = %d, want %d", deletedID, ownerNote.ID)
	}
	if remaining := countStoredNotes(t, ctx, db, ownerNote.ID); remaining != 0 {
		t.Fatalf("owner note rows after owner delete = %d, want 0", remaining)
	}
	if remaining := countStoredNotes(t, ctx, db, otherNote.ID); remaining != 1 {
		t.Fatalf("other note rows after owner delete = %d, want 1", remaining)
	}
}
