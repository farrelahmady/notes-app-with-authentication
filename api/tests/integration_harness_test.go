package tests

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"peo.local/app/internal/app"
	"peo.local/app/internal/auth"
	"peo.local/app/internal/config"
	"peo.local/app/internal/migrate"
	"peo.local/app/internal/notes"
	"peo.local/app/internal/store"
)

const integrationHarnessRequestTimeout = 15 * time.Second

// integrationHarness is the reusable PostgreSQL integration fixture for tests
// that need two distinct authenticated users, separate cookie jars, an
// unauthenticated client, and uniquely marked notes. It uses the real
// PostgreSQL database from DATABASE_URL whose schema has been applied with
// `make migrate`; it never falls back to mocks, in-memory storage, or a silent
// skip. All fixture rows are cleaned up deterministically through t.Cleanup and
// the exported Cleanup method.
type integrationHarness struct {
	RunID string

	Ctx     context.Context
	DB      *sql.DB
	Router  http.Handler
	Server  *httptest.Server
	BaseURL string

	UserA     *integrationUser
	UserB     *integrationUser
	Anonymous *integrationClient

	// NoteA and NoteB are uniquely marked notes seeded for UserA and UserB
	// through the production POST /api/v1/notes endpoint during fixture setup.
	NoteA integrationNote
	NoteB integrationNote

	fixtureEmails  []string
	fixtureUserIDs []int64
}

// integrationUser describes one authenticated fixture user and the HTTP client
// carrying that user's opaque session cookie in its own cookie jar.
type integrationUser struct {
	ID       int64
	IDString string
	Email    string
	Password string
	Client   *integrationClient
}

// integrationClient wraps an HTTP client with an isolated cookie jar pointed at
// the harness test server. Each user gets its own instance; the anonymous
// client never logs in and therefore keeps an empty jar.
type integrationClient struct {
	label      string
	baseURL    string
	base       *url.URL
	httpClient *http.Client
}

// integrationResponse is the fully read HTTP response returned by the harness
// clients so callers can assert status, headers, and body without leaking
// response bodies or closing handles early.
type integrationResponse struct {
	StatusCode int
	Header     http.Header
	Body       []byte
}

// integrationNote is the decoded fixture note returned by the notes API.
type integrationNote struct {
	ID           int64
	IDString     string
	UserID       int64
	UserIDString string
	Title        string
	Content      string
	CreatedAt    string
	UpdatedAt    string
}

// newIntegrationHarness verifies PostgreSQL connectivity and schema
// availability, starts an HTTP server around the production router, registers
// and logs in two unique users through the public auth endpoints, and seeds one
// unique note per user. Any setup or cleanup problem fails the test explicitly.
func newIntegrationHarness(t *testing.T) *integrationHarness {
	t.Helper()

	dsn, err := resolveIntegrationDatabaseURL()
	if err != nil {
		t.Fatalf("harness integrasi PostgreSQL: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	t.Cleanup(cancel)

	db, err := openIntegrationDatabase(ctx, dsn)
	if err != nil {
		t.Fatalf("harness integrasi PostgreSQL: %v", err)
	}
	t.Cleanup(func() {
		if closeErr := db.Close(); closeErr != nil {
			t.Errorf("harness integrasi PostgreSQL: tutup koneksi database: %v", closeErr)
		}
	})

	runID := fmt.Sprintf("%d-%s", time.Now().UTC().UnixNano(), randomSuffix(t))
	emailA := fmt.Sprintf("integration.a.%s@example.com", runID)
	emailB := fmt.Sprintf("integration.b.%s@example.com", runID)
	passwordA := "HarnessPasswordA-" + runID
	passwordB := "HarnessPasswordB-" + runID

	h := &integrationHarness{
		RunID:         runID,
		Ctx:           ctx,
		DB:            db,
		fixtureEmails: []string{emailA, emailB},
	}

	// Registered after db.Close so cleanup runs before the connection closes
	// (t.Cleanup executes in LIFO order).
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cleanupCancel()
		if cleanupErr := h.cleanup(cleanupCtx); cleanupErr != nil {
			t.Errorf("harness integrasi PostgreSQL: %v", cleanupErr)
		}
	})

	h.Router = app.NewRouterWithConfig(
		store.New(db),
		config.SessionConfig{TTL: time.Hour, CookieSecure: false},
		notes.NewPostgresStore(db),
	)
	h.Server = httptest.NewServer(h.Router)
	h.BaseURL = h.Server.URL
	t.Cleanup(func() {
		h.Server.Close()
		if h.UserA != nil && h.UserA.Client != nil {
			h.UserA.Client.close()
		}
		if h.UserB != nil && h.UserB.Client != nil {
			h.UserB.Client.close()
		}
		if h.Anonymous != nil {
			h.Anonymous.close()
		}
	})

	anonymous, err := newIntegrationClient(h.BaseURL, "anonymous")
	if err != nil {
		t.Fatalf("harness integrasi PostgreSQL: %v", err)
	}
	h.Anonymous = anonymous

	clientA, err := newIntegrationClient(h.BaseURL, "user-a")
	if err != nil {
		t.Fatalf("harness integrasi PostgreSQL: %v", err)
	}
	h.UserA = h.registerAndLoginUser(t, clientA, "A", emailA, passwordA)

	clientB, err := newIntegrationClient(h.BaseURL, "user-b")
	if err != nil {
		t.Fatalf("harness integrasi PostgreSQL: %v", err)
	}
	h.UserB = h.registerAndLoginUser(t, clientB, "B", emailB, passwordB)

	h.NoteA = h.CreateUniqueNote(t, h.UserA, "seeded-a")
	h.NoteB = h.CreateUniqueNote(t, h.UserB, "seeded-b")
	return h
}

// resolveIntegrationDatabaseURL reads DATABASE_URL and rejects an empty value.
func resolveIntegrationDatabaseURL() (string, error) {
	dsn := strings.TrimSpace(os.Getenv("DATABASE_URL"))
	if dsn == "" {
		return "", errors.New("DATABASE_URL wajib diisi untuk integration test PostgreSQL nyata")
	}
	return dsn, nil
}

// openIntegrationDatabase connects to the real PostgreSQL database, verifies
// that the expected tables/columns and every repository migration are present,
// and returns the open handle. It returns a descriptive error instead of
// skipping when DATABASE_URL is empty, unreachable, or unmigrated.
func openIntegrationDatabase(ctx context.Context, dsn string) (*sql.DB, error) {
	if strings.TrimSpace(dsn) == "" {
		return nil, errors.New("DATABASE_URL wajib diisi untuk integration test PostgreSQL nyata")
	}
	db, err := migrate.Open(ctx, dsn)
	if err != nil {
		return nil, fmt.Errorf("tidak dapat terhubung ke PostgreSQL dari DATABASE_URL: %w", err)
	}
	if err := verifyIntegrationSchema(ctx, db); err != nil {
		_ = db.Close()
		return nil, err
	}
	return db, nil
}

// verifyIntegrationSchema checks that all application tables, key columns, and
// every discovered migration are applied. This makes missing migrations an
// explicit failure before any fixture data is written.
func verifyIntegrationSchema(ctx context.Context, db *sql.DB) error {
	requiredTables := []string{"users", "sessions", "notes"}
	for _, table := range requiredTables {
		var regclass sql.NullString
		if err := db.QueryRowContext(ctx, `SELECT to_regclass($1)`, "public."+table).Scan(&regclass); err != nil {
			return fmt.Errorf("periksa skema PostgreSQL untuk tabel %s: %w", table, err)
		}
		if !regclass.Valid || strings.TrimSpace(regclass.String) == "" {
			return fmt.Errorf("skema PostgreSQL belum diterapkan: tabel %s tidak ditemukan; jalankan `make migrate`", table)
		}
	}

	requiredColumns := []struct {
		table  string
		column string
	}{
		{table: "users", column: "id"},
		{table: "users", column: "email"},
		{table: "users", column: "password_hash"},
		{table: "sessions", column: "id"},
		{table: "sessions", column: "user_id"},
		{table: "sessions", column: "token_hash"},
		{table: "sessions", column: "expires_at"},
		{table: "sessions", column: "revoked_at"},
		{table: "notes", column: "id"},
		{table: "notes", column: "user_id"},
		{table: "notes", column: "title"},
		{table: "notes", column: "content"},
	}
	for _, required := range requiredColumns {
		var count int
		if err := db.QueryRowContext(ctx, `
			SELECT count(*)
			FROM information_schema.columns
			WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
			required.table, required.column,
		).Scan(&count); err != nil {
			return fmt.Errorf("periksa skema PostgreSQL untuk kolom %s.%s: %w", required.table, required.column, err)
		}
		if count != 1 {
			return fmt.Errorf("skema PostgreSQL belum diterapkan: kolom %s.%s tidak ditemukan; jalankan `make migrate`", required.table, required.column)
		}
	}

	dir, err := integrationMigrationsDir()
	if err != nil {
		return err
	}
	statuses, err := migrate.Status(ctx, db, dir)
	if err != nil {
		return fmt.Errorf("periksa status migrasi PostgreSQL: %w", err)
	}
	var pending []string
	for _, status := range statuses {
		if !status.Applied {
			pending = append(pending, fmt.Sprintf("%06d %s", status.Version, status.Name))
		}
	}
	if len(pending) > 0 {
		return fmt.Errorf(
			"skema PostgreSQL belum diterapkan: migrasi belum diterapkan (%s); jalankan `make migrate`",
			strings.Join(pending, ", "),
		)
	}
	return nil
}

func integrationMigrationsDir() (string, error) {
	_, thisFile, _, ok := runtime.Caller(0)
	if !ok {
		return "", errors.New("tidak dapat menentukan path file harness integrasi")
	}
	dir := filepath.Join(filepath.Dir(thisFile), "..", "migrations")
	if _, err := os.Stat(dir); err != nil {
		return "", fmt.Errorf("direktori migrasi tidak ditemukan di %s: %w", dir, err)
	}
	return dir, nil
}

func newIntegrationClient(baseURL, label string) (*integrationClient, error) {
	parsed, err := url.Parse(baseURL)
	if err != nil {
		return nil, fmt.Errorf("parse base URL harness: %w", err)
	}
	jar, err := cookiejar.New(nil)
	if err != nil {
		return nil, fmt.Errorf("buat cookie jar %s: %w", label, err)
	}
	return &integrationClient{
		label:   label,
		baseURL: strings.TrimRight(baseURL, "/"),
		base:    parsed,
		httpClient: &http.Client{
			Jar:     jar,
			Timeout: integrationHarnessRequestTimeout,
		},
	}, nil
}

func (c *integrationClient) close() {
	if c != nil && c.httpClient != nil {
		c.httpClient.CloseIdleConnections()
	}
}

// Do performs one HTTP request with the client's isolated cookie jar. An empty
// body sends no request body and no Content-Type header.
func (c *integrationClient) Do(t *testing.T, method, target, body string) *integrationResponse {
	t.Helper()
	var reader io.Reader
	if body != "" {
		reader = strings.NewReader(body)
	}
	req, err := http.NewRequest(method, c.baseURL+target, reader)
	if err != nil {
		t.Fatalf("client %s: buat request %s %s: %v", c.label, method, target, err)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		t.Fatalf("client %s: request %s %s gagal: %v", c.label, method, target, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("client %s: baca respons %s %s: %v", c.label, method, target, err)
	}
	return &integrationResponse{
		StatusCode: resp.StatusCode,
		Header:     resp.Header.Clone(),
		Body:       raw,
	}
}

// DoJSON marshals payload as JSON and performs the request through Do.
func (c *integrationClient) DoJSON(t *testing.T, method, target string, payload any) *integrationResponse {
	t.Helper()
	var body string
	if payload != nil {
		encoded, err := json.Marshal(payload)
		if err != nil {
			t.Fatalf("client %s: marshal payload %s %s: %v", c.label, method, target, err)
		}
		body = string(encoded)
	}
	return c.Do(t, method, target, body)
}

// Cookies returns a copy of the cookies currently stored in this client's jar.
func (c *integrationClient) Cookies(t *testing.T) []*http.Cookie {
	t.Helper()
	stored := c.httpClient.Jar.Cookies(c.base)
	cookies := make([]*http.Cookie, 0, len(stored))
	for _, cookie := range stored {
		copied := *cookie
		cookies = append(cookies, &copied)
	}
	return cookies
}

// Cookie returns a copy of the named cookie from this client's jar, or nil when
// the jar has no such cookie.
func (c *integrationClient) Cookie(t *testing.T, name string) *http.Cookie {
	t.Helper()
	var found *http.Cookie
	for _, cookie := range c.Cookies(t) {
		if cookie.Name == name {
			if found != nil {
				t.Fatalf("client %s: cookie %q tersimpan lebih dari sekali", c.label, name)
			}
			found = cookie
		}
	}
	return found
}

// DecodeJSON decodes the response body into a generic JSON object.
func (r *integrationResponse) DecodeJSON(t *testing.T) map[string]any {
	t.Helper()
	var decoded map[string]any
	if err := json.Unmarshal(r.Body, &decoded); err != nil {
		t.Fatalf("decode JSON respons: %v; body=%s", err, string(r.Body))
	}
	return decoded
}

func integrationEnvelopeData(t *testing.T, resp *integrationResponse) map[string]any {
	t.Helper()
	envelope := resp.DecodeJSON(t)
	data, ok := envelope["data"].(map[string]any)
	if !ok {
		t.Fatalf("respons tidak memiliki objek data: %s", string(resp.Body))
	}
	return data
}

func (h *integrationHarness) trackUserID(userID int64) {
	for _, existing := range h.fixtureUserIDs {
		if existing == userID {
			return
		}
	}
	h.fixtureUserIDs = append(h.fixtureUserIDs, userID)
}

// registerAndLoginUser exercises the production registration and login
// endpoints, keeps the resulting session cookie inside client's own jar, and
// verifies the session through GET /api/v1/auth/session.
func (h *integrationHarness) registerAndLoginUser(
	t *testing.T,
	client *integrationClient,
	label, email, password string,
) *integrationUser {
	t.Helper()
	credentials := map[string]string{
		"email":    email,
		"password": password,
	}
	registerResp := h.Anonymous.DoJSON(t, http.MethodPost, "/api/v1/auth/register", credentials)
	if registerResp.StatusCode != http.StatusCreated {
		t.Fatalf("harness user %s: register status=%d body=%s", label, registerResp.StatusCode, string(registerResp.Body))
	}
	registerData := integrationEnvelopeData(t, registerResp)
	idString, _ := registerData["id"].(string)
	userID, err := strconv.ParseInt(idString, 10, 64)
	if err != nil || userID <= 0 {
		t.Fatalf("harness user %s: id hasil register tidak valid %q", label, idString)
	}
	normalizedEmail := strings.ToLower(strings.TrimSpace(email))
	if got, _ := registerData["email"].(string); got != normalizedEmail {
		t.Fatalf("harness user %s: email hasil register = %q, want %q", label, got, normalizedEmail)
	}
	h.trackUserID(userID)
	if cookies := h.Anonymous.Cookies(t); len(cookies) != 0 {
		t.Fatalf("harness user %s: registrasi tidak boleh membuat cookie pada klien anonim", label)
	}

	loginResp := client.DoJSON(t, http.MethodPost, "/api/v1/auth/login", credentials)
	if loginResp.StatusCode != http.StatusOK {
		t.Fatalf("harness user %s: login status=%d body=%s", label, loginResp.StatusCode, string(loginResp.Body))
	}
	cookie := client.Cookie(t, auth.SessionCookieName)
	if cookie == nil || cookie.Value == "" {
		t.Fatalf("harness user %s: login tidak mengisi cookie jar sesi", label)
	}

	sessionResp := client.Do(t, http.MethodGet, "/api/v1/auth/session", "")
	if sessionResp.StatusCode != http.StatusOK {
		t.Fatalf("harness user %s: status sesi=%d body=%s", label, sessionResp.StatusCode, string(sessionResp.Body))
	}
	sessionData := integrationEnvelopeData(t, sessionResp)
	if sessionData["id"] != idString || sessionData["email"] != normalizedEmail {
		t.Fatalf("harness user %s: data sesi tidak cocok dengan user hasil register", label)
	}

	return &integrationUser{
		ID:       userID,
		IDString: idString,
		Email:    normalizedEmail,
		Password: password,
		Client:   client,
	}
}

// CreateUniqueNote creates a note through the production API using the user's
// cookie-jar client. Title and content include the harness run marker so tests
// can assert uniqueness and search/isolation behavior without collisions.
func (h *integrationHarness) CreateUniqueNote(t *testing.T, user *integrationUser, label string) integrationNote {
	t.Helper()
	if user == nil || user.Client == nil {
		t.Fatal("harness integrasi PostgreSQL: user untuk catatan tidak tersedia")
	}
	title := fmt.Sprintf("[%s] %s title", h.RunID, label)
	content := fmt.Sprintf("[%s] %s content", h.RunID, label)
	resp := user.Client.DoJSON(t, http.MethodPost, "/api/v1/notes", map[string]string{
		"title":   title,
		"content": content,
	})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("harness user %s: create note status=%d body=%s", user.Email, resp.StatusCode, string(resp.Body))
	}
	note := integrationNoteFromJSON(t, integrationEnvelopeData(t, resp))
	if note.UserID != user.ID || note.UserIDString != user.IDString {
		t.Fatalf("harness: user_id catatan = %q, want %q", note.UserIDString, user.IDString)
	}
	if note.Title != title || note.Content != content {
		t.Fatalf("harness: catatan tidak mempertahankan judul/konten unik yang dikirim")
	}
	return note
}

// Cleanup removes every fixture row and verifies that no users, sessions, or
// notes remain for the fixture users. It is idempotent so tests may call it
// explicitly and the automatic t.Cleanup pass can safely run again.
func (h *integrationHarness) Cleanup(t *testing.T) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := h.cleanup(ctx); err != nil {
		t.Fatalf("harness integrasi PostgreSQL: %v", err)
	}
}

func (h *integrationHarness) cleanup(ctx context.Context) error {
	if h == nil || h.DB == nil {
		return nil
	}
	for _, email := range h.fixtureEmails {
		if _, err := h.DB.ExecContext(ctx, `
			DELETE FROM notes
			WHERE user_id IN (SELECT id FROM users WHERE lower(email) = lower($1))`, email); err != nil {
			return fmt.Errorf("hapus catatan fixture %s: %w", email, err)
		}
		if _, err := h.DB.ExecContext(ctx, `
			DELETE FROM sessions
			WHERE user_id IN (SELECT id FROM users WHERE lower(email) = lower($1))`, email); err != nil {
			return fmt.Errorf("hapus sesi fixture %s: %w", email, err)
		}
		if _, err := h.DB.ExecContext(ctx, `
			DELETE FROM users WHERE lower(email) = lower($1)`, email); err != nil {
			return fmt.Errorf("hapus pengguna fixture %s: %w", email, err)
		}
	}
	for _, email := range h.fixtureEmails {
		var count int
		if err := h.DB.QueryRowContext(ctx, `
			SELECT count(*) FROM users WHERE lower(email) = lower($1)`, email).Scan(&count); err != nil {
			return fmt.Errorf("verifikasi cleanup pengguna fixture %s: %w", email, err)
		}
		if count != 0 {
			return fmt.Errorf("cleanup pengguna fixture %s gagal: %d baris tersisa", email, count)
		}
	}
	for _, userID := range h.fixtureUserIDs {
		var noteCount, sessionCount int
		if err := h.DB.QueryRowContext(ctx, `
			SELECT count(*) FROM notes WHERE user_id = $1`, userID).Scan(&noteCount); err != nil {
			return fmt.Errorf("verifikasi cleanup catatan fixture user %d: %w", userID, err)
		}
		if err := h.DB.QueryRowContext(ctx, `
			SELECT count(*) FROM sessions WHERE user_id = $1`, userID).Scan(&sessionCount); err != nil {
			return fmt.Errorf("verifikasi cleanup sesi fixture user %d: %w", userID, err)
		}
		if noteCount != 0 || sessionCount != 0 {
			return fmt.Errorf(
				"cleanup data fixture user %d gagal: notes=%d sessions=%d",
				userID, noteCount, sessionCount,
			)
		}
	}
	return nil
}

func integrationNoteFromJSON(t *testing.T, data map[string]any) integrationNote {
	t.Helper()
	idString, _ := data["id"].(string)
	id, err := strconv.ParseInt(idString, 10, 64)
	if err != nil || id <= 0 {
		t.Fatalf("harness: id catatan tidak valid %q", idString)
	}
	userIDString, _ := data["user_id"].(string)
	userID, err := strconv.ParseInt(userIDString, 10, 64)
	if err != nil || userID <= 0 {
		t.Fatalf("harness: user_id catatan tidak valid %q", userIDString)
	}
	title, _ := data["title"].(string)
	content, _ := data["content"].(string)
	createdAt, _ := data["created_at"].(string)
	updatedAt, _ := data["updated_at"].(string)
	return integrationNote{
		ID:           id,
		IDString:     idString,
		UserID:       userID,
		UserIDString: userIDString,
		Title:        title,
		Content:      content,
		CreatedAt:    createdAt,
		UpdatedAt:    updatedAt,
	}
}
