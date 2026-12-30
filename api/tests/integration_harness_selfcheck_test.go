package tests

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"peo.local/app/internal/auth"
)

func assertHarnessFixtureRemoved(t *testing.T, h *integrationHarness) {
	t.Helper()
	for _, email := range []string{h.UserA.Email, h.UserB.Email} {
		var users int
		if err := h.DB.QueryRowContext(h.Ctx,
			`SELECT count(*) FROM users WHERE lower(email) = lower($1)`, email,
		).Scan(&users); err != nil {
			t.Fatalf("count users for %s after cleanup: %v", email, err)
		}
		if users != 0 {
			t.Fatalf("users rows for %s after cleanup = %d, want 0", email, users)
		}
	}
	for _, user := range []*integrationUser{h.UserA, h.UserB} {
		var users, sessions, notes int
		if err := h.DB.QueryRowContext(h.Ctx, `SELECT count(*) FROM users WHERE id = $1`, user.ID).Scan(&users); err != nil {
			t.Fatalf("count user %d after cleanup: %v", user.ID, err)
		}
		if err := h.DB.QueryRowContext(h.Ctx, `SELECT count(*) FROM sessions WHERE user_id = $1`, user.ID).Scan(&sessions); err != nil {
			t.Fatalf("count sessions for user %d after cleanup: %v", user.ID, err)
		}
		if err := h.DB.QueryRowContext(h.Ctx, `SELECT count(*) FROM notes WHERE user_id = $1`, user.ID).Scan(&notes); err != nil {
			t.Fatalf("count notes for user %d after cleanup: %v", user.ID, err)
		}
		if users != 0 || sessions != 0 || notes != 0 {
			t.Fatalf("fixture user %d rows after cleanup: users=%d sessions=%d notes=%d, want 0/0/0", user.ID, users, sessions, notes)
		}
	}
}

func TestIntegrationHarnessFixtureAndCleanupIntegration(t *testing.T) {
	h := newIntegrationHarness(t)

	if h.UserA == nil || h.UserB == nil {
		t.Fatal("harness did not create both users A and B")
	}
	if h.UserA.ID <= 0 || h.UserB.ID <= 0 {
		t.Fatalf("fixture user ids = (%d, %d), want positive", h.UserA.ID, h.UserB.ID)
	}
	if h.UserA.ID == h.UserB.ID {
		t.Fatalf("fixture users share id %d", h.UserA.ID)
	}
	if h.UserA.Email == h.UserB.Email {
		t.Fatalf("fixture users share email %q", h.UserA.Email)
	}
	for _, user := range []*integrationUser{h.UserA, h.UserB} {
		if !strings.Contains(user.Email, h.RunID) {
			t.Fatalf("fixture email %q does not contain unique run marker %q", user.Email, h.RunID)
		}
	}
	if h.UserA.Client == h.UserB.Client {
		t.Fatal("users A and B share one HTTP client")
	}
	if h.UserA.Client.httpClient.Jar == h.UserB.Client.httpClient.Jar {
		t.Fatal("users A and B share one cookie jar")
	}

	cookieA := h.UserA.Client.Cookie(t, auth.SessionCookieName)
	cookieB := h.UserB.Client.Cookie(t, auth.SessionCookieName)
	if cookieA == nil || cookieA.Value == "" {
		t.Fatal("user A has no session cookie in its cookie jar")
	}
	if cookieB == nil || cookieB.Value == "" {
		t.Fatal("user B has no session cookie in its cookie jar")
	}
	if cookieA.Value == cookieB.Value {
		t.Fatal("users A and B received the same session token")
	}
	if len(h.Anonymous.Cookies(t)) != 0 {
		t.Fatalf("anonymous client has cookies in its jar: %d", len(h.Anonymous.Cookies(t)))
	}

	// Verify both users, sessions, password hashes (not raw passwords), and
	// session token digests persisted in real PostgreSQL.
	for _, check := range []struct {
		label  string
		user   *integrationUser
		cookie *http.Cookie
	}{
		{label: "A", user: h.UserA, cookie: cookieA},
		{label: "B", user: h.UserB, cookie: cookieB},
	} {
		var storedID int64
		var storedEmail, storedHash string
		if err := h.DB.QueryRowContext(h.Ctx,
			`SELECT id, email, password_hash FROM users WHERE lower(email) = lower($1)`,
			check.user.Email,
		).Scan(&storedID, &storedEmail, &storedHash); err != nil {
			t.Fatalf("query fixture user %s: %v", check.label, err)
		}
		if storedID != check.user.ID || storedEmail != check.user.Email {
			t.Fatalf("stored user %s = (%d, %q), want (%d, %q)", check.label, storedID, storedEmail, check.user.ID, check.user.Email)
		}
		if !strings.HasPrefix(storedHash, "$argon2id$") || strings.Contains(storedHash, check.user.Password) {
			t.Fatalf("user %s password was not stored as an Argon2id hash", check.label)
		}

		digest := sha256.Sum256([]byte(check.cookie.Value))
		tokenHash := hex.EncodeToString(digest[:])
		var matchingSessions int
		if err := h.DB.QueryRowContext(h.Ctx,
			`SELECT count(*) FROM sessions WHERE user_id = $1 AND token_hash = $2`,
			check.user.ID, tokenHash,
		).Scan(&matchingSessions); err != nil {
			t.Fatalf("query session for user %s: %v", check.label, err)
		}
		if matchingSessions != 1 {
			t.Fatalf("sessions matching user %s cookie = %d, want 1", check.label, matchingSessions)
		}
	}

	// Both authenticated clients resolve their own identity via the session
	// endpoint; the anonymous client is rejected without receiving a cookie.
	for _, check := range []struct {
		label string
		user  *integrationUser
	}{
		{label: "A", user: h.UserA},
		{label: "B", user: h.UserB},
	} {
		resp := check.user.Client.Do(t, http.MethodGet, "/api/v1/auth/session", "")
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("session status for user %s = %d, want 200; body=%s", check.label, resp.StatusCode, string(resp.Body))
		}
		data := integrationEnvelopeData(t, resp)
		if data["id"] != check.user.IDString || data["email"] != check.user.Email {
			t.Fatalf("session data for user %s = %#v, want id=%q email=%q", check.label, data, check.user.IDString, check.user.Email)
		}
	}
	anonymousResp := h.Anonymous.Do(t, http.MethodGet, "/api/v1/notes", "")
	if anonymousResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("anonymous GET /api/v1/notes status = %d, want 401", anonymousResp.StatusCode)
	}
	if got := anonymousResp.Header.Values("Set-Cookie"); len(got) != 0 {
		t.Fatalf("anonymous response Set-Cookie = %v, want none", got)
	}

	// Seeded notes belong to A and B respectively and carry the unique run
	// marker; an additional helper-created note is also unique.
	if h.NoteA.ID <= 0 || h.NoteB.ID <= 0 || h.NoteA.ID == h.NoteB.ID {
		t.Fatalf("seeded note ids = (%d, %d), want two distinct positive ids", h.NoteA.ID, h.NoteB.ID)
	}
	if h.NoteA.UserID != h.UserA.ID || h.NoteB.UserID != h.UserB.ID {
		t.Fatalf("seeded note owners = (%d, %d), want (%d, %d)", h.NoteA.UserID, h.NoteB.UserID, h.UserA.ID, h.UserB.ID)
	}
	if !strings.Contains(h.NoteA.Title, h.RunID) || !strings.Contains(h.NoteB.Title, h.RunID) ||
		!strings.Contains(h.NoteA.Content, h.RunID) || !strings.Contains(h.NoteB.Content, h.RunID) {
		t.Fatalf("seeded notes do not carry unique run marker %q", h.RunID)
	}
	extraA := h.CreateUniqueNote(t, h.UserA, "extra-a")
	if extraA.ID == h.NoteA.ID || extraA.Title == h.NoteA.Title {
		t.Fatalf("extra note %+v collides with seeded note %+v", extraA, h.NoteA)
	}
	for _, note := range []integrationNote{h.NoteA, h.NoteB, extraA} {
		var storedUserID int64
		var storedTitle, storedContent string
		if err := h.DB.QueryRowContext(h.Ctx,
			`SELECT user_id, title, content FROM notes WHERE id = $1`, note.ID,
		).Scan(&storedUserID, &storedTitle, &storedContent); err != nil {
			t.Fatalf("query stored note %d: %v", note.ID, err)
		}
		if storedUserID != note.UserID || storedTitle != note.Title || storedContent != note.Content {
			t.Fatalf("stored note %d = (%d, %q, %q), want (%d, %q, %q)",
				note.ID, storedUserID, storedTitle, storedContent, note.UserID, note.Title, note.Content)
		}
	}

	// List endpoints stay isolated per cookie jar.
	for _, check := range []struct {
		label string
		user  *integrationUser
		want  []string
	}{
		{label: "A", user: h.UserA, want: []string{h.NoteA.IDString, extraA.IDString}},
		{label: "B", user: h.UserB, want: []string{h.NoteB.IDString}},
	} {
		resp := check.user.Client.Do(t, http.MethodGet, "/api/v1/notes", "")
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("list status for user %s = %d, want 200; body=%s", check.label, resp.StatusCode, string(resp.Body))
		}
		var envelope notesReadEnvelope
		if err := json.Unmarshal(resp.Body, &envelope); err != nil {
			t.Fatalf("decode list envelope for user %s: %v", check.label, err)
		}
		var list []notesReadNoteJSON
		if err := json.Unmarshal(envelope.Data, &list); err != nil {
			t.Fatalf("decode note list for user %s: %v", check.label, err)
		}
		if len(list) != len(check.want) {
			t.Fatalf("user %s list len = %d, want %d: %+v", check.label, len(list), len(check.want), list)
		}
		seen := map[string]bool{}
		for _, item := range list {
			if item.UserID != check.user.IDString {
				t.Fatalf("user %s list contains foreign user_id %q", check.label, item.UserID)
			}
			seen[item.ID] = true
		}
		for _, wantID := range check.want {
			if !seen[wantID] {
				t.Fatalf("user %s list missing note %s: %+v", check.label, wantID, list)
			}
		}
	}

	// Deterministic cleanup removes fixture notes, sessions, and users; the
	// automatic t.Cleanup pass will run again idempotently after the test.
	h.Cleanup(t)
	assertHarnessFixtureRemoved(t, h)

	expiredResp := h.UserA.Client.Do(t, http.MethodGet, "/api/v1/notes", "")
	if expiredResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("deleted fixture session status = %d, want 401", expiredResp.StatusCode)
	}
}

func TestIntegrationHarnessExplicitFailuresIntegration(t *testing.T) {
	t.Run("missing DATABASE_URL environment", func(t *testing.T) {
		t.Setenv("DATABASE_URL", "   ")
		if _, err := resolveIntegrationDatabaseURL(); err == nil {
			t.Fatal("resolveIntegrationDatabaseURL() with empty DATABASE_URL returned nil error, want explicit failure")
		} else if !strings.Contains(err.Error(), "DATABASE_URL") {
			t.Fatalf("empty DATABASE_URL error = %q, want message mentioning DATABASE_URL", err)
		}

		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := openIntegrationDatabase(ctx, ""); err == nil {
			t.Fatal("openIntegrationDatabase() with empty DATABASE_URL returned nil error, want explicit failure")
		} else if !strings.Contains(err.Error(), "DATABASE_URL") {
			t.Fatalf("empty DSN error = %q, want message mentioning DATABASE_URL", err)
		}
	})

	t.Run("malformed DATABASE_URL", func(t *testing.T) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		db, err := openIntegrationDatabase(ctx, "not-a-valid-postgres-url")
		if err == nil {
			_ = db.Close()
			t.Fatal("openIntegrationDatabase() with malformed DATABASE_URL returned nil error")
		}
		if !strings.Contains(err.Error(), "tidak dapat terhubung") {
			t.Fatalf("malformed DSN error = %q, want explicit connection failure message", err)
		}
	})

	t.Run("unreachable DATABASE_URL", func(t *testing.T) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		dsn := "postgresql://127.0.0.1:1/app?sslmode=disable&connect_timeout=1"
		db, err := openIntegrationDatabase(ctx, dsn)
		if err == nil {
			_ = db.Close()
			t.Fatal("openIntegrationDatabase() against unreachable PostgreSQL returned nil error")
		}
		if !strings.Contains(err.Error(), "tidak dapat terhubung") {
			t.Fatalf("unreachable DSN error = %q, want explicit connection failure message", err)
		}
	})

	t.Run("schema not applied", func(t *testing.T) {
		dsn, err := resolveIntegrationDatabaseURL()
		if err != nil {
			t.Fatalf("resolve DATABASE_URL: %v", err)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()

		admin, tempDSN, dbName := createTempDatabase(t, dsn)
		t.Cleanup(func() {
			dropTempDatabase(t, admin, nil, dbName)
		})

		db, err := openIntegrationDatabase(ctx, tempDSN)
		if err == nil {
			_ = db.Close()
			t.Fatal("openIntegrationDatabase() on an unmigrated database returned nil error")
		}
		message := strings.ToLower(err.Error())
		if !strings.Contains(message, "skema") && !strings.Contains(message, "migrasi") {
			t.Fatalf("unmigrated schema error = %q, want explicit schema/migration failure message", err)
		}
	})
}

func TestIntegrationHarnessRepeatableRunsIntegration(t *testing.T) {
	var previousRunID string
	for i := 0; i < 2; i++ {
		t.Run(fmt.Sprintf("run-%d", i+1), func(t *testing.T) {
			h := newIntegrationHarness(t)
			if previousRunID != "" && h.RunID == previousRunID {
				t.Fatalf("repeat run reused run marker %q", h.RunID)
			}
			previousRunID = h.RunID

			if h.NoteA.ID <= 0 || h.NoteB.ID <= 0 {
				t.Fatalf("repeat run seeded notes invalid: A=%d B=%d", h.NoteA.ID, h.NoteB.ID)
			}
			extraB := h.CreateUniqueNote(t, h.UserB, fmt.Sprintf("repeat-b-%d", i+1))
			if extraB.ID <= 0 || extraB.UserID != h.UserB.ID {
				t.Fatalf("repeat run extra note invalid: %+v", extraB)
			}

			var userCount int
			if err := h.DB.QueryRowContext(h.Ctx,
				`SELECT count(*) FROM users WHERE lower(email) IN (lower($1), lower($2))`,
				h.UserA.Email, h.UserB.Email,
			).Scan(&userCount); err != nil {
				t.Fatalf("count repeat users: %v", err)
			}
			if userCount != 2 {
				t.Fatalf("repeat run user count = %d, want 2", userCount)
			}

			h.Cleanup(t)
			assertHarnessFixtureRemoved(t, h)
		})
	}
}
