package tests

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"peo.local/app/internal/auth/session"
	"peo.local/app/internal/migrate"
	"peo.local/app/internal/store"
)

// newStoreTestDB creates an isolated temporary PostgreSQL database, applies all
// repository migrations through the standard migration runner, and drops the
// database when the test finishes. This keeps repository tests repeatable
// against the real PostgreSQL from DATABASE_URL without touching app data.
func newStoreTestDB(t *testing.T) (context.Context, *sql.DB) {
	t.Helper()
	dsn := strings.TrimSpace(os.Getenv("DATABASE_URL"))
	if dsn == "" {
		t.Fatal("DATABASE_URL wajib diisi untuk integration test repository PostgreSQL")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	t.Cleanup(cancel)

	admin, tempDSN, dbName := createTempDatabase(t, dsn)
	tempDB, err := migrate.Open(ctx, tempDSN)
	if err != nil {
		dropTempDatabase(t, admin, nil, dbName)
		t.Fatalf("connect temporary database: %v", err)
	}
	t.Cleanup(func() {
		dropTempDatabase(t, admin, tempDB, dbName)
	})

	if _, err := migrate.Up(ctx, tempDB, migrationsDir(t)); err != nil {
		t.Fatalf("apply migrations: %v", err)
	}
	return ctx, tempDB
}

func uniqueStoreEmail(t *testing.T) string {
	t.Helper()
	return fmt.Sprintf("Store.User+%s@Example.COM", randomSuffix(t))
}

func cleanupUserByID(t *testing.T, db *sql.DB, userID int64) {
	t.Helper()
	t.Cleanup(func() {
		if _, err := db.Exec(`DELETE FROM users WHERE id = $1`, userID); err != nil {
			t.Errorf("cleanup user %d: %v", userID, err)
		}
	})
}

func TestStoreCreateAndGetUserIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	repo := store.New(db)

	rawEmail := "  " + uniqueStoreEmail(t) + " \t"
	normalizedEmail := strings.ToLower(strings.TrimSpace(rawEmail))
	const passwordHash = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA"

	created, err := repo.CreateUser(ctx, rawEmail, passwordHash)
	if err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}
	cleanupUserByID(t, db, created.ID)
	if created.ID <= 0 {
		t.Fatalf("CreateUser() id = %d, want > 0", created.ID)
	}
	if created.Email != normalizedEmail {
		t.Fatalf("CreateUser() email = %q, want %q", created.Email, normalizedEmail)
	}
	if created.PasswordHash != passwordHash {
		t.Fatalf("CreateUser() password hash mismatch")
	}

	got, err := repo.GetUserByEmail(ctx, "  "+strings.ToUpper(normalizedEmail)+"  ")
	if err != nil {
		t.Fatalf("GetUserByEmail() error = %v", err)
	}
	if got.ID != created.ID || got.Email != normalizedEmail || got.PasswordHash != passwordHash {
		t.Fatalf("GetUserByEmail() = %+v, want id=%d email=%q matching password hash", got, created.ID, normalizedEmail)
	}

	var storedEmail, storedHash string
	if err := db.QueryRow(`SELECT email, password_hash FROM users WHERE id = $1`, created.ID).Scan(&storedEmail, &storedHash); err != nil {
		t.Fatalf("query stored user: %v", err)
	}
	if storedEmail != normalizedEmail || storedHash != passwordHash {
		t.Fatalf("stored user = (email=%q, hash=%q), want normalized email and supplied hash", storedEmail, storedHash)
	}

	if _, err := repo.GetUserByEmail(ctx, "missing-"+randomSuffix(t)+"@example.com"); !errors.Is(err, store.ErrUserNotFound) {
		t.Fatalf("GetUserByEmail() missing error = %v, want ErrUserNotFound", err)
	}
}

func TestStoreCreateUserEmailUniqueViolationIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	repo := store.New(db)

	rawEmail := uniqueStoreEmail(t)
	normalizedEmail := strings.ToLower(strings.TrimSpace(rawEmail))
	created, err := repo.CreateUser(ctx, rawEmail, "hash-first")
	if err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}
	cleanupUserByID(t, db, created.ID)

	duplicates := []string{
		normalizedEmail,
		"  " + strings.ToUpper(normalizedEmail) + " \t",
	}
	for _, duplicate := range duplicates {
		_, err := repo.CreateUser(ctx, duplicate, "hash-second")
		if !errors.Is(err, store.ErrEmailAlreadyExists) {
			t.Fatalf("CreateUser(%q) error = %v, want ErrEmailAlreadyExists", duplicate, err)
		}
		message := strings.ToLower(err.Error())
		for _, leaked := range []string{"23505", "users_email_lower_uidx", "insert into", "sql"} {
			if strings.Contains(message, leaked) {
				t.Fatalf("duplicate error %q leaks internal detail %q", err, leaked)
			}
		}
	}

	var count int
	if err := db.QueryRow(`SELECT count(*) FROM users WHERE lower(email) = $1`, normalizedEmail).Scan(&count); err != nil {
		t.Fatalf("count users by email: %v", err)
	}
	if count != 1 {
		t.Fatalf("user count for %q = %d, want 1", normalizedEmail, count)
	}
}

func TestStoreCreateUserConcurrentInsertIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	repo := store.New(db)

	email := strings.ToLower(uniqueStoreEmail(t))
	variants := []string{
		email,
		"  " + strings.ToUpper(email) + " ",
	}

	start := make(chan struct{})
	errs := make(chan error, len(variants))
	var wg sync.WaitGroup
	for i, variant := range variants {
		wg.Add(1)
		go func(index int, candidate string) {
			defer wg.Done()
			<-start
			_, err := repo.CreateUser(ctx, candidate, fmt.Sprintf("hash-%d", index))
			errs <- err
		}(i, variant)
	}
	close(start)
	wg.Wait()
	close(errs)

	var succeeded, duplicated, unexpected int
	for err := range errs {
		switch {
		case err == nil:
			succeeded++
		case errors.Is(err, store.ErrEmailAlreadyExists):
			duplicated++
		default:
			unexpected++
			t.Errorf("concurrent CreateUser() unexpected error = %v", err)
		}
	}
	if succeeded != 1 || duplicated != 1 || unexpected != 0 {
		t.Fatalf("concurrent results = success:%d duplicate:%d unexpected:%d, want 1/1/0", succeeded, duplicated, unexpected)
	}

	var count int
	if err := db.QueryRow(`SELECT count(*) FROM users WHERE lower(email) = $1`, email).Scan(&count); err != nil {
		t.Fatalf("count concurrent users: %v", err)
	}
	if count != 1 {
		t.Fatalf("user count after concurrent insert = %d, want 1", count)
	}

	var userID int64
	if err := db.QueryRow(`SELECT id FROM users WHERE lower(email) = $1`, email).Scan(&userID); err != nil {
		t.Fatalf("load concurrent user id: %v", err)
	}
	cleanupUserByID(t, db, userID)
}

func TestStoreCreateSessionPersistenceIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	repo := store.New(db)

	user, err := repo.CreateUser(ctx, uniqueStoreEmail(t), "hash-user")
	if err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}
	cleanupUserByID(t, db, user.ID)

	rawToken, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("GenerateToken() error = %v", err)
	}
	digest := session.HashToken(rawToken)
	expectedTokenHash := hex.EncodeToString(digest[:])
	now := time.Now().UTC().Truncate(time.Microsecond)
	expiresAt := session.ExpiresAt(now, 2*time.Hour)

	created, err := repo.CreateSession(ctx, user.ID, digest, expiresAt)
	if err != nil {
		t.Fatalf("CreateSession() error = %v", err)
	}
	if created.ID <= 0 {
		t.Fatalf("CreateSession() id = %d, want > 0", created.ID)
	}
	if created.UserID != user.ID {
		t.Fatalf("CreateSession() user_id = %d, want %d", created.UserID, user.ID)
	}
	if created.TokenHash != expectedTokenHash {
		t.Fatalf("CreateSession() token_hash = %q, want lowercase SHA-256 hex %q", created.TokenHash, expectedTokenHash)
	}
	if len(created.TokenHash) != sha256.Size*2 {
		t.Fatalf("CreateSession() token_hash length = %d, want %d hex chars", len(created.TokenHash), sha256.Size*2)
	}
	if created.TokenHash == rawToken || strings.Contains(created.TokenHash, rawToken) {
		t.Fatal("CreateSession() stored raw token instead of digest")
	}
	if !created.ExpiresAt.Equal(expiresAt) {
		t.Fatalf("CreateSession() expires_at = %v, want %v", created.ExpiresAt, expiresAt)
	}

	var storedUserID int64
	var storedTokenHash string
	var storedExpiresAt time.Time
	if err := db.QueryRow(
		`SELECT user_id, token_hash, expires_at FROM sessions WHERE id = $1`,
		created.ID,
	).Scan(&storedUserID, &storedTokenHash, &storedExpiresAt); err != nil {
		t.Fatalf("query stored session: %v", err)
	}
	if storedUserID != user.ID {
		t.Fatalf("stored session user_id = %d, want %d", storedUserID, user.ID)
	}
	if storedTokenHash != expectedTokenHash {
		t.Fatalf("stored session token_hash = %q, want %q", storedTokenHash, expectedTokenHash)
	}
	if storedTokenHash == rawToken {
		t.Fatal("stored session token_hash equals raw token")
	}
	if !storedExpiresAt.UTC().Equal(expiresAt) {
		t.Fatalf("stored session expires_at = %v, want %v", storedExpiresAt.UTC(), expiresAt)
	}

	var rawTokenRows int
	if err := db.QueryRow(`SELECT count(*) FROM sessions WHERE token_hash = $1`, rawToken).Scan(&rawTokenRows); err != nil {
		t.Fatalf("count sessions with raw token: %v", err)
	}
	if rawTokenRows != 0 {
		t.Fatalf("sessions rows containing raw token = %d, want 0", rawTokenRows)
	}

	// A second distinct token for the same user must also succeed.
	secondToken, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("GenerateToken() second error = %v", err)
	}
	if _, err := repo.CreateSession(ctx, user.ID, session.HashToken(secondToken), expiresAt.Add(time.Hour)); err != nil {
		t.Fatalf("CreateSession() second session error = %v", err)
	}

	// Deleting the user must clean up sessions through ON DELETE CASCADE.
	if _, err := db.Exec(`DELETE FROM users WHERE id = $1`, user.ID); err != nil {
		t.Fatalf("delete user: %v", err)
	}
	var remainingSessions int
	if err := db.QueryRow(`SELECT count(*) FROM sessions WHERE user_id = $1`, user.ID).Scan(&remainingSessions); err != nil {
		t.Fatalf("count remaining sessions: %v", err)
	}
	if remainingSessions != 0 {
		t.Fatalf("remaining sessions after user delete = %d, want 0", remainingSessions)
	}
}

func TestStoreCreateSessionTokenHashUniqueAndUserReferenceIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	repo := store.New(db)

	user, err := repo.CreateUser(ctx, uniqueStoreEmail(t), "hash-user")
	if err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}
	cleanupUserByID(t, db, user.ID)

	digest := session.HashToken("reused-token-" + randomSuffix(t))
	expiresAt := time.Now().UTC().Add(time.Hour)
	if _, err := repo.CreateSession(ctx, user.ID, digest, expiresAt); err != nil {
		t.Fatalf("CreateSession() first error = %v", err)
	}

	if _, err := repo.CreateSession(ctx, user.ID, digest, expiresAt); !errors.Is(err, store.ErrTokenHashAlreadyExists) {
		t.Fatalf("CreateSession() duplicate error = %v, want ErrTokenHashAlreadyExists", err)
	}

	otherDigest := session.HashToken("orphan-token-" + randomSuffix(t))
	if _, err := repo.CreateSession(ctx, 999999999, otherDigest, expiresAt); !errors.Is(err, store.ErrUserNotFound) {
		t.Fatalf("CreateSession() missing user error = %v, want ErrUserNotFound", err)
	}
}
