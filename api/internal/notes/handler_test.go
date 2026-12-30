package notes

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"peo.local/app/internal/auth"
	"peo.local/app/internal/httpapi"
)

type fakeStore struct {
	calls  int
	listFn func(ctx context.Context, userID int64) ([]Note, error)
	getFn  func(ctx context.Context, userID, noteID int64) (Note, error)
}

func (f *fakeStore) Create(ctx context.Context, userID int64, title, content string) (Note, error) {
	return Note{}, errors.New("unexpected Create call")
}

func (f *fakeStore) List(ctx context.Context, userID int64) ([]Note, error) {
	f.calls++
	if f.listFn != nil {
		return f.listFn(ctx, userID)
	}
	return nil, nil
}

func (f *fakeStore) Get(ctx context.Context, userID, noteID int64) (Note, error) {
	f.calls++
	if f.getFn != nil {
		return f.getFn(ctx, userID, noteID)
	}
	return Note{}, ErrNotFound
}

func (f *fakeStore) Update(ctx context.Context, userID, noteID int64, title, content string) (Note, error) {
	return Note{}, errors.New("unexpected Update call")
}

func (f *fakeStore) Delete(ctx context.Context, userID, noteID int64) (int64, error) {
	return 0, errors.New("unexpected Delete call")
}

func requestWithPrincipal(method, target string, userID int64) *http.Request {
	req := httptest.NewRequest(method, target, nil)
	return req.WithContext(auth.WithPrincipal(req.Context(), auth.Principal{UserID: userID, SessionID: 99}))
}

func getNoteWithRouter(handler *Handler, target string, userID int64) *httptest.ResponseRecorder {
	r := chi.NewRouter()
	r.Get("/notes/{id}", handler.Get)
	req := requestWithPrincipal(http.MethodGet, target, userID)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	return rec
}

func decodeTestEnvelope(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var decoded map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &decoded); err != nil {
		t.Fatalf("decode response: %v; body=%s", err, rec.Body.String())
	}
	return decoded
}

func assertTestNotFound(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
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
	envelope := decodeTestEnvelope(t, rec)
	if len(envelope) != 1 {
		t.Fatalf("envelope keys = %v, want only error", envelope)
	}
	errorObject, ok := envelope["error"].(map[string]any)
	if !ok {
		t.Fatalf("missing error object: %s", rec.Body.String())
	}
	if len(errorObject) != 3 {
		t.Fatalf("error keys = %v, want code, message, requestId", errorObject)
	}
	if errorObject["code"] != CodeNotFound || errorObject["message"] != MessageNotFound {
		t.Fatalf("404 error = %#v, want %s/%s", errorObject, CodeNotFound, MessageNotFound)
	}
	if _, hasDetails := errorObject["details"]; hasDetails {
		t.Fatalf("404 must not include details: %s", rec.Body.String())
	}
	headerID := rec.Header().Get(httpapi.RequestIDHeader)
	if errorObject["requestId"] != headerID {
		t.Fatalf("error.requestId = %v, header %q", errorObject["requestId"], headerID)
	}
	return errorObject
}

func TestHandlerListEmptyReturnsJSONArray(t *testing.T) {
	store := &fakeStore{}
	var seenUserID int64
	store.listFn = func(_ context.Context, userID int64) ([]Note, error) {
		seenUserID = userID
		return nil, nil
	}
	handler := NewHandler(store)
	req := requestWithPrincipal(http.MethodGet, "/api/v1/notes", 7)
	rec := httptest.NewRecorder()

	handler.List(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	if seenUserID != 7 {
		t.Fatalf("List userID = %d, want 7", seenUserID)
	}
	if store.calls != 1 {
		t.Fatalf("store calls = %d, want 1", store.calls)
	}
	var envelope struct {
		Data json.RawMessage `json:"data"`
		Meta struct {
			RequestID string `json:"requestId"`
		} `json:"meta"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode list response: %v", err)
	}
	if strings.TrimSpace(string(envelope.Data)) != "[]" {
		t.Fatalf("data = %s, want []", string(envelope.Data))
	}
	headerID := rec.Header().Get(httpapi.RequestIDHeader)
	if headerID == "" || envelope.Meta.RequestID != headerID {
		t.Fatalf("meta.requestId = %q, header = %q", envelope.Meta.RequestID, headerID)
	}
}

func TestHandlerListMapsTimestampAndIDs(t *testing.T) {
	created := time.Date(2025, 3, 4, 5, 6, 7, 123456000, time.UTC)
	updated := created.Add(time.Hour)
	store := &fakeStore{}
	store.listFn = func(_ context.Context, userID int64) ([]Note, error) {
		return []Note{{
			ID:        42,
			UserID:    userID,
			Title:     "Judul",
			Content:   "",
			CreatedAt: created.In(time.FixedZone("WIB", 7*3600)),
			UpdatedAt: updated,
		}}, nil
	}
	handler := NewHandler(store)
	rec := httptest.NewRecorder()

	handler.List(rec, requestWithPrincipal(http.MethodGet, "/api/v1/notes", 7))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	var envelope struct {
		Data []map[string]any `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode list response: %v", err)
	}
	if len(envelope.Data) != 1 {
		t.Fatalf("data len = %d, want 1", len(envelope.Data))
	}
	note := envelope.Data[0]
	if note["id"] != "42" || note["user_id"] != "7" {
		t.Fatalf("note ids = (%v, %v), want decimal strings", note["id"], note["user_id"])
	}
	if note["title"] != "Judul" || note["content"] != "" {
		t.Fatalf("note title/content = (%v, %v)", note["title"], note["content"])
	}
	if note["created_at"] != created.Format(time.RFC3339Nano) {
		t.Fatalf("created_at = %v, want %s", note["created_at"], created.Format(time.RFC3339Nano))
	}
	if note["updated_at"] != updated.Format(time.RFC3339Nano) {
		t.Fatalf("updated_at = %v, want %s", note["updated_at"], updated.Format(time.RFC3339Nano))
	}
}

func TestHandlerGetInvalidIDReturnsNotFoundWithoutStoreCall(t *testing.T) {
	for _, raw := range []string{
		"abc",
		"12abc",
		"0",
		"-1",
		"+1",
		"1.5",
		"999999999999999999999999999999",
	} {
		t.Run(raw, func(t *testing.T) {
			store := &fakeStore{}
			handler := NewHandler(store)
			rec := getNoteWithRouter(handler, "/notes/"+raw, 7)

			assertTestNotFound(t, rec)
			if store.calls != 0 {
				t.Fatalf("store calls = %d, want 0 for invalid id", store.calls)
			}
		})
	}
}

func TestHandlerGetNotFoundAndForeignAreOpaque(t *testing.T) {
	store := &fakeStore{}
	var seenUserID, seenNoteID int64
	store.getFn = func(_ context.Context, userID, noteID int64) (Note, error) {
		seenUserID = userID
		seenNoteID = noteID
		return Note{}, ErrNotFound
	}
	handler := NewHandler(store)
	rec := getNoteWithRouter(handler, "/notes/42", 7)

	assertTestNotFound(t, rec)
	if seenUserID != 7 || seenNoteID != 42 {
		t.Fatalf("store Get args = (%d, %d), want (7, 42)", seenUserID, seenNoteID)
	}
	if store.calls != 1 {
		t.Fatalf("store calls = %d, want 1", store.calls)
	}
}

func TestHandlerGetUnexpectedErrorReturnsGeneric500(t *testing.T) {
	store := &fakeStore{}
	store.getFn = func(_ context.Context, _, _ int64) (Note, error) {
		return Note{}, errors.New("SECRET SQL SELECT password FROM notes")
	}
	handler := NewHandler(store)
	rec := getNoteWithRouter(handler, "/notes/42", 7)

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500; body=%s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	if strings.Contains(rec.Body.String(), "SECRET") || strings.Contains(rec.Body.String(), "SELECT") {
		t.Fatalf("500 leaked internal detail: %s", rec.Body.String())
	}
	envelope := decodeTestEnvelope(t, rec)
	errorObject := envelope["error"].(map[string]any)
	if errorObject["code"] != httpapi.CodeInternalError || errorObject["message"] != httpapi.MessageInternalError {
		t.Fatalf("500 error = %#v", errorObject)
	}
}

func TestHandlerGetSuccessUsesSessionUserAndRouteID(t *testing.T) {
	created := time.Date(2025, 3, 4, 5, 6, 7, 0, time.UTC)
	store := &fakeStore{}
	var seenUserID, seenNoteID int64
	store.getFn = func(_ context.Context, userID, noteID int64) (Note, error) {
		seenUserID = userID
		seenNoteID = noteID
		return Note{
			ID:        noteID,
			UserID:    userID,
			Title:     "Detail",
			Content:   "Isi",
			CreatedAt: created,
			UpdatedAt: created.Add(time.Minute),
		}, nil
	}
	handler := NewHandler(store)
	rec := getNoteWithRouter(handler, "/notes/42", 7)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	if seenUserID != 7 || seenNoteID != 42 {
		t.Fatalf("store Get args = (%d, %d), want (7, 42)", seenUserID, seenNoteID)
	}
	var envelope struct {
		Data map[string]any `json:"data"`
		Meta map[string]any `json:"meta"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode detail response: %v", err)
	}
	if envelope.Data["id"] != "42" || envelope.Data["user_id"] != "7" {
		t.Fatalf("data = %#v", envelope.Data)
	}
	if envelope.Data["title"] != "Detail" || envelope.Data["content"] != "Isi" {
		t.Fatalf("data = %#v", envelope.Data)
	}
	if envelope.Meta["requestId"] != rec.Header().Get(httpapi.RequestIDHeader) {
		t.Fatalf("meta.requestId = %v, header = %q", envelope.Meta["requestId"], rec.Header().Get(httpapi.RequestIDHeader))
	}
}

func TestHandlerMissingPrincipalFailsClosedBeforeStoreOrParsing(t *testing.T) {
	for _, tc := range []struct {
		name string
		run  func(*Handler) *httptest.ResponseRecorder
	}{
		{
			name: "list",
			run: func(h *Handler) *httptest.ResponseRecorder {
				rec := httptest.NewRecorder()
				h.List(rec, httptest.NewRequest(http.MethodGet, "/api/v1/notes", nil))
				return rec
			},
		},
		{
			name: "detail valid id",
			run: func(h *Handler) *httptest.ResponseRecorder {
				r := chi.NewRouter()
				r.Get("/notes/{id}", h.Get)
				rec := httptest.NewRecorder()
				r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/notes/42", nil))
				return rec
			},
		},
		{
			name: "detail invalid id",
			run: func(h *Handler) *httptest.ResponseRecorder {
				r := chi.NewRouter()
				r.Get("/notes/{id}", h.Get)
				rec := httptest.NewRecorder()
				r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/notes/not-an-id", nil))
				return rec
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store := &fakeStore{}
			rec := tc.run(NewHandler(store))
			if rec.Code != http.StatusUnauthorized {
				t.Fatalf("status = %d, want 401; body=%s", rec.Code, rec.Body.String())
			}
			if got := rec.Header().Get("Content-Type"); got != "application/json" {
				t.Fatalf("Content-Type = %q, want application/json", got)
			}
			envelope := decodeTestEnvelope(t, rec)
			errorObject := envelope["error"].(map[string]any)
			if errorObject["code"] != httpapi.CodeUnauthorized {
				t.Fatalf("error.code = %v, want UNAUTHORIZED", errorObject["code"])
			}
			if store.calls != 0 {
				t.Fatalf("store calls = %d, want 0", store.calls)
			}
		})
	}
}
