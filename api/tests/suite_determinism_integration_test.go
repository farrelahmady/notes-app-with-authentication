package tests

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"

	"peo.local/app/internal/app"
	"peo.local/app/internal/auth"
	"peo.local/app/internal/config"
	"peo.local/app/internal/notes"
	"peo.local/app/internal/store"
)

const suiteFailureProbeTest = "TestNotesContractCRUDOwnerHarnessIntegration"

// TestSuitePersistenceAcrossFreshServerIntegration proves that notes and the
// opaque session are persisted in PostgreSQL rather than held in process
// memory. It reads and mutates the created note through a brand new database
// handle, router, and HTTP server after the original request completes, and
// verifies every state transition directly with PostgreSQL queries.
func TestSuitePersistenceAcrossFreshServerIntegration(t *testing.T) {
	h := newIntegrationHarness(t)

	persistToken := "persist-" + h.RunID
	createTitleRaw := fmt.Sprintf("  [%s] fresh server title  ", persistToken)
	createTitle := strings.TrimSpace(createTitleRaw)
	createContent := fmt.Sprintf("[%s] fresh server content", persistToken)
	createResp := h.UserA.Client.DoJSON(t, http.MethodPost, "/api/v1/notes", map[string]string{
		"title":   createTitleRaw,
		"content": createContent,
	})
	createData, _ := notesContractAssertSuccess(t, createResp, http.StatusCreated)
	created := notesContractDecodeNote(t, createData)
	if created.UserID != h.UserA.IDString || created.Title != createTitle || created.Content != createContent {
		t.Fatalf("created note = %+v, want user_id=%q title=%q content=%q",
			created, h.UserA.IDString, createTitle, createContent)
	}
	createdID, err := strconv.ParseInt(created.ID, 10, 64)
	if err != nil || createdID <= 0 {
		t.Fatalf("created note id = %q, want positive decimal id", created.ID)
	}
	initialStored := loadStoredNote(t, h.Ctx, h.DB, createdID)
	if initialStored.userID != h.UserA.ID ||
		initialStored.title != createTitle ||
		initialStored.content != createContent {
		t.Fatalf("stored created note = %+v, want owner=%d title=%q content=%q",
			initialStored, h.UserA.ID, createTitle, createContent)
	}

	// Build an independent server and database handle over the same
	// PostgreSQL schema. No in-memory state is shared with the first server.
	dsn, err := resolveIntegrationDatabaseURL()
	if err != nil {
		t.Fatalf("resolve DATABASE_URL: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	t.Cleanup(cancel)
	freshDB, err := openIntegrationDatabase(ctx, dsn)
	if err != nil {
		t.Fatalf("open fresh PostgreSQL connection: %v", err)
	}
	t.Cleanup(func() {
		if closeErr := freshDB.Close(); closeErr != nil {
			t.Errorf("close fresh PostgreSQL connection: %v", closeErr)
		}
	})

	freshRouter := app.NewRouterWithConfig(
		store.New(freshDB),
		config.SessionConfig{TTL: time.Hour, CookieSecure: false},
		notes.NewPostgresStore(freshDB),
	)
	freshServer := httptest.NewServer(freshRouter)
	t.Cleanup(freshServer.Close)
	freshClient, err := newIntegrationClient(freshServer.URL, "fresh-server-a")
	if err != nil {
		t.Fatalf("create fresh server client: %v", err)
	}
	t.Cleanup(freshClient.close)

	sessionCookie := h.UserA.Client.Cookie(t, auth.SessionCookieName)
	if sessionCookie == nil || sessionCookie.Value == "" {
		t.Fatal("user A has no persisted session cookie to reuse")
	}
	freshClient.httpClient.Jar.SetCookies(freshClient.base, []*http.Cookie{{
		Name:  auth.SessionCookieName,
		Value: sessionCookie.Value,
		Path:  "/",
	}})

	sessionResp := freshClient.Do(t, http.MethodGet, "/api/v1/auth/session", "")
	sessionData, _ := notesContractAssertSuccess(t, sessionResp, http.StatusOK)
	sessionObject, ok := sessionData.(map[string]any)
	if !ok || sessionObject["id"] != h.UserA.IDString || sessionObject["email"] != h.UserA.Email {
		t.Fatalf("session data on fresh server = %#v, want id=%q email=%q",
			sessionData, h.UserA.IDString, h.UserA.Email)
	}

	detailResp := freshClient.Do(t, http.MethodGet, "/api/v1/notes/"+created.ID, "")
	detailData, _ := notesContractAssertSuccess(t, detailResp, http.StatusOK)
	if detail := notesContractDecodeNote(t, detailData); detail != created {
		t.Fatalf("detail from fresh server = %+v, want persisted note %+v", detail, created)
	}

	listResp := freshClient.Do(t, http.MethodGet, "/api/v1/notes", "")
	listData, _ := notesContractAssertSuccess(t, listResp, http.StatusOK)
	list := notesContractDecodeList(t, listData)
	if len(list) != 2 {
		t.Fatalf("fresh server list len = %d, want 2: %+v", len(list), list)
	}
	for _, item := range list {
		if item.UserID != h.UserA.IDString {
			t.Fatalf("fresh server list item user_id = %q, want %q: %+v",
				item.UserID, h.UserA.IDString, item)
		}
		if item.ID == h.NoteB.IDString || item.Title == h.NoteB.Title || item.Content == h.NoteB.Content {
			t.Fatalf("fresh server list leaked user B note: %+v", item)
		}
	}
	if got, found := notesContractFindNote(list, created.ID); !found || got != created {
		t.Fatalf("fresh server list note = %+v (found=%v), want %+v", got, found, created)
	}

	searchResp := freshClient.Do(
		t,
		http.MethodGet,
		"/api/v1/notes?q="+persistToken,
		"",
	)
	searchData, _ := notesContractAssertSuccess(t, searchResp, http.StatusOK)
	searchList := notesContractDecodeList(t, searchData)
	if len(searchList) != 1 || searchList[0] != created {
		t.Fatalf("fresh server search by persistence token = %+v, want only %+v", searchList, created)
	}

	updateTitle := fmt.Sprintf("[%s] fresh server updated title", persistToken)
	updateContent := fmt.Sprintf("[%s] fresh server updated content", persistToken)
	updateResp := freshClient.DoJSON(t, http.MethodPut, "/api/v1/notes/"+created.ID, map[string]string{
		"title":   updateTitle,
		"content": updateContent,
	})
	updateData, _ := notesContractAssertSuccess(t, updateResp, http.StatusOK)
	updated := notesContractDecodeNote(t, updateData)
	if updated.ID != created.ID ||
		updated.UserID != created.UserID ||
		updated.CreatedAt != created.CreatedAt ||
		updated.Title != updateTitle ||
		updated.Content != updateContent {
		t.Fatalf("updated note on fresh server = %+v, want identity/created_at preserved from %+v", updated, created)
	}
	storedAfterUpdate := loadStoredNote(t, ctx, freshDB, createdID)
	if storedAfterUpdate.userID != h.UserA.ID ||
		storedAfterUpdate.title != updateTitle ||
		storedAfterUpdate.content != updateContent ||
		!storedAfterUpdate.createdAt.UTC().Equal(initialStored.createdAt.UTC()) {
		t.Fatalf("stored updated note = %+v, want owner=%d title=%q content=%q created_at=%v",
			storedAfterUpdate, h.UserA.ID, updateTitle, updateContent, initialStored.createdAt)
	}

	readAfterUpdateResp := freshClient.Do(t, http.MethodGet, "/api/v1/notes/"+created.ID, "")
	readAfterUpdateData, _ := notesContractAssertSuccess(t, readAfterUpdateResp, http.StatusOK)
	if detail := notesContractDecodeNote(t, readAfterUpdateData); detail != updated {
		t.Fatalf("detail after fresh-server update = %+v, want %+v", detail, updated)
	}

	deleteResp := freshClient.Do(t, http.MethodDelete, "/api/v1/notes/"+created.ID, "")
	deleteData, _ := notesContractAssertSuccess(t, deleteResp, http.StatusOK)
	deleteObject, ok := deleteData.(map[string]any)
	if !ok || len(deleteObject) != 1 || deleteObject["id"] != created.ID {
		t.Fatalf("delete data = %#v, want only id %q", deleteData, created.ID)
	}
	if remaining := countStoredNotes(t, ctx, freshDB, createdID); remaining != 0 {
		t.Fatalf("stored rows for deleted note %d = %d, want 0", createdID, remaining)
	}
	if remaining := countStoredNotes(t, h.Ctx, h.DB, createdID); remaining != 0 {
		t.Fatalf("original connection still sees %d rows for deleted note %d", remaining, createdID)
	}

	deletedDetailResp := freshClient.Do(t, http.MethodGet, "/api/v1/notes/"+created.ID, "")
	_ = notesContractAssertNotFound(
		t,
		deletedDetailResp,
		updated.Title,
		updated.Content,
		h.UserA.Email,
		strconv.Quote(created.ID),
		strconv.Quote(h.UserA.IDString),
	)
}

// runSuiteSubprocess executes this test binary for a single named test with
// controlled environment variables. It is used to prove that the integration
// suite fails explicitly (never skips) when PostgreSQL configuration or schema
// is unusable, without terminating the parent test process.
func runSuiteSubprocess(t *testing.T, testName string, envOverrides map[string]string) (string, error) {
	t.Helper()
	cmd := exec.Command(
		os.Args[0],
		"-test.run=^"+testName+"$",
		"-test.v",
		"-test.count=1",
		"-test.timeout=90s",
	)
	env := make([]string, 0, len(os.Environ())+len(envOverrides))
	for _, entry := range os.Environ() {
		key, _, ok := strings.Cut(entry, "=")
		if !ok {
			continue
		}
		if _, overridden := envOverrides[key]; overridden {
			continue
		}
		env = append(env, entry)
	}
	for key, value := range envOverrides {
		env = append(env, key+"="+value)
	}
	cmd.Env = env
	output, err := cmd.CombinedOutput()
	return string(output), err
}

func assertSuiteSubprocessFailedExplicitly(
	t *testing.T,
	label, output string,
	err error,
	wantSubstrings ...string,
) {
	t.Helper()
	if err == nil {
		t.Fatalf("%s: subprocess unexpectedly succeeded; output:\n%s", label, output)
	}
	lowerOutput := strings.ToLower(output)
	for _, want := range wantSubstrings {
		if !strings.Contains(lowerOutput, strings.ToLower(want)) {
			t.Fatalf("%s: subprocess output missing %q; output:\n%s", label, want, output)
		}
	}
	if !strings.Contains(output, "=== RUN   "+suiteFailureProbeTest) {
		t.Fatalf("%s: probe test did not execute; output:\n%s", label, output)
	}
	if strings.Contains(output, "--- PASS: "+suiteFailureProbeTest) {
		t.Fatalf("%s: probe test unexpectedly passed; output:\n%s", label, output)
	}
	if strings.Contains(output, "--- SKIP") || strings.Contains(lowerOutput, "skip:") {
		t.Fatalf("%s: probe test was skipped instead of failing explicitly; output:\n%s", label, output)
	}
	if !strings.Contains(output, "--- FAIL: "+suiteFailureProbeTest) {
		t.Fatalf("%s: probe test did not report an explicit failure; output:\n%s", label, output)
	}
}

// TestSuiteExplicitFailureWhenDatabaseUnavailableIntegration runs a real
// integration test in a child process with missing/invalid DATABASE_URL and
// with a real PostgreSQL database whose schema has not been migrated. Every
// case must fail explicitly with a clear message and without skipping.
func TestSuiteExplicitFailureWhenDatabaseUnavailableIntegration(t *testing.T) {
	unstableCases := []struct {
		name string
		dsn  string
		want []string
	}{
		{
			name: "missing DATABASE_URL",
			dsn:  "",
			want: []string{"DATABASE_URL", "harness integrasi PostgreSQL"},
		},
		{
			name: "malformed DATABASE_URL",
			dsn:  "not-a-valid-postgres-url",
			want: []string{"tidak dapat terhubung", "DATABASE_URL"},
		},
		{
			name: "unreachable PostgreSQL",
			dsn:  "postgresql://127.0.0.1:1/app?sslmode=disable&connect_timeout=1",
			want: []string{"tidak dapat terhubung", "DATABASE_URL"},
		},
	}
	for _, tc := range unstableCases {
		t.Run(tc.name, func(t *testing.T) {
			output, err := runSuiteSubprocess(t, suiteFailureProbeTest, map[string]string{
				"DATABASE_URL": tc.dsn,
			})
			assertSuiteSubprocessFailedExplicitly(t, tc.name, output, err, tc.want...)
		})
	}

	t.Run("schema not applied", func(t *testing.T) {
		dsn, err := resolveIntegrationDatabaseURL()
		if err != nil {
			t.Fatalf("resolve DATABASE_URL: %v", err)
		}
		admin, tempDSN, dbName := createTempDatabase(t, dsn)
		t.Cleanup(func() {
			dropTempDatabase(t, admin, nil, dbName)
		})
		output, err := runSuiteSubprocess(t, suiteFailureProbeTest, map[string]string{
			"DATABASE_URL": tempDSN,
		})
		assertSuiteSubprocessFailedExplicitly(
			t,
			"schema not applied",
			output,
			err,
			"skema PostgreSQL belum diterapkan",
			"make migrate",
		)
	})
}

// TestSuiteRepeatableRunsPreserveUnrelatedDataIntegration proves two complete
// harness lifecycles can run on the same database while an unrelated user and
// note already exist. Harness fixtures remain isolated, cleanup leaves zero
// fixture rows behind, and unrelated data is never touched.
func TestSuiteRepeatableRunsPreserveUnrelatedDataIntegration(t *testing.T) {
	dsn, err := resolveIntegrationDatabaseURL()
	if err != nil {
		t.Fatalf("resolve DATABASE_URL: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	t.Cleanup(cancel)
	db, err := openIntegrationDatabase(ctx, dsn)
	if err != nil {
		t.Fatalf("open PostgreSQL connection: %v", err)
	}
	t.Cleanup(func() {
		if closeErr := db.Close(); closeErr != nil {
			t.Errorf("close PostgreSQL connection: %v", closeErr)
		}
	})

	sentinelSuffix := randomSuffix(t)
	sentinelEmail := fmt.Sprintf("suite.sentinel.%s@example.com", sentinelSuffix)
	sentinelTitle := fmt.Sprintf("[%s] unrelated sentinel title", sentinelSuffix)
	sentinelContent := fmt.Sprintf("[%s] unrelated sentinel content", sentinelSuffix)
	sentinelUser, err := store.New(db).CreateUser(ctx, sentinelEmail, sessionAuthTestPasswordHash)
	if err != nil {
		t.Fatalf("create unrelated sentinel user: %v", err)
	}
	t.Cleanup(func() {
		if _, deleteErr := db.ExecContext(ctx, `DELETE FROM users WHERE id = $1`, sentinelUser.ID); deleteErr != nil {
			t.Errorf("delete unrelated sentinel user %d: %v", sentinelUser.ID, deleteErr)
		}
	})
	sentinelNote, err := notes.NewPostgresStore(db).Create(ctx, sentinelUser.ID, sentinelTitle, sentinelContent)
	if err != nil {
		t.Fatalf("create unrelated sentinel note: %v", err)
	}

	for i := 0; i < 2; i++ {
		t.Run(fmt.Sprintf("run-%d", i+1), func(t *testing.T) {
			h := newIntegrationHarness(t)
			if h.UserA.Email == sentinelEmail || h.UserB.Email == sentinelEmail {
				t.Fatalf("harness fixture reused unrelated sentinel email %q", sentinelEmail)
			}

			// Harness list/search behavior is unaffected by the unrelated row.
			searchList := notesSearchContractSearch(t, h.UserA.Client, sentinelSuffix)
			if len(searchList) != 0 {
				t.Fatalf("harness user A search leaked unrelated sentinel note: %+v", searchList)
			}
			listResp := h.UserA.Client.Do(t, http.MethodGet, "/api/v1/notes", "")
			listData, _ := notesContractAssertSuccess(t, listResp, http.StatusOK)
			list := notesContractDecodeList(t, listData)
			for _, item := range list {
				if item.ID == strconv.FormatInt(sentinelNote.ID, 10) ||
					item.Title == sentinelTitle || item.Content == sentinelContent {
					t.Fatalf("harness user A list leaked unrelated sentinel note: %+v", item)
				}
			}

			h.Cleanup(t)
			assertHarnessFixtureRemoved(t, h)

			storedSentinel := loadStoredNote(t, ctx, db, sentinelNote.ID)
			if storedSentinel.userID != sentinelUser.ID ||
				storedSentinel.title != sentinelTitle ||
				storedSentinel.content != sentinelContent {
				t.Fatalf("unrelated sentinel note changed: %+v", storedSentinel)
			}
		})
	}
}
