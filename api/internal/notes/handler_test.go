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
	calls    int
	createFn func(ctx context.Context, userID int64, title, content string) (Note, error)
	listFn   func(ctx context.Context, userID int64) ([]Note, error)
	getFn    func(ctx context.Context, userID, noteID int64) (Note, error)
	updateFn func(ctx context.Context, userID, noteID int64, title, content string) (Note, error)
	deleteFn func(ctx context.Context, userID, noteID int64) (int64, error)
}

func (f *fakeStore) Create(ctx context.Context, userID int64, title, content string) (Note, error) {
	f.calls++
	if f.createFn != nil {
		return f.createFn(ctx, userID, title, content)
	}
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
	f.calls++
	if f.updateFn != nil {
		return f.updateFn(ctx, userID, noteID, title, content)
	}
	return Note{}, errors.New("unexpected Update call")
}

func (f *fakeStore) Delete(ctx context.Context, userID, noteID int64) (int64, error) {
	f.calls++
	if f.deleteFn != nil {
		return f.deleteFn(ctx, userID, noteID)
	}
	return 0, errors.New("unexpected Delete call")
}

func requestWithPrincipal(method, target string, userID int64) *http.Request {
	req := httptest.NewRequest(method, target, nil)
	return req.WithContext(auth.WithPrincipal(req.Context(), auth.Principal{UserID: userID, SessionID: 99}))
}

func requestWithPrincipalAndBody(method, target, body string, userID int64) *http.Request {
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	return req.WithContext(auth.WithPrincipal(req.Context(), auth.Principal{UserID: userID, SessionID: 99}))
}

func serveWithRouter(handler *Handler, method, target, body string, userID int64, withPrincipal bool) *httptest.ResponseRecorder {
	r := chi.NewRouter()
	r.Post("/notes", handler.Create)
	r.Put("/notes/{id}", handler.Update)
	r.Delete("/notes/{id}", handler.Delete)
	var req *http.Request
	if withPrincipal {
		req = requestWithPrincipalAndBody(method, target, body, userID)
	} else {
		req = httptest.NewRequest(method, target, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	return rec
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

func TestHandlerNonPositivePrincipalFailsClosedBeforeStoreOrParsing(t *testing.T) {
	cases := []struct {
		name   string
		method string
		target string
		body   string
	}{
		{name: "list", method: http.MethodGet, target: "/notes"},
		{name: "search invalid q", method: http.MethodGet, target: "/notes?q=" + strings.Repeat("a", 101)},
		{name: "get maybe invalid id", method: http.MethodGet, target: "/notes/not-an-id"},
		{name: "create malformed body", method: http.MethodPost, target: "/notes", body: `{`},
		{name: "update malformed body invalid id", method: http.MethodPut, target: "/notes/not-an-id", body: `{`},
		{name: "delete invalid id", method: http.MethodDelete, target: "/notes/not-an-id"},
	}
	for _, userID := range []int64{0, -1} {
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				store := &fakeStore{}
				handler := NewHandler(store)
				r := chi.NewRouter()
				r.Get("/notes", handler.List)
				r.Post("/notes", handler.Create)
				r.Get("/notes/{id}", handler.Get)
				r.Put("/notes/{id}", handler.Update)
				r.Delete("/notes/{id}", handler.Delete)

				req := httptest.NewRequest(tc.method, tc.target, strings.NewReader(tc.body))
				req.Header.Set("Content-Type", "application/json")
				req = req.WithContext(auth.WithPrincipal(req.Context(), auth.Principal{UserID: userID, SessionID: 99}))
				rec := httptest.NewRecorder()
				r.ServeHTTP(rec, req)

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
}

func decodeNoteSuccessData(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	var envelope struct {
		Data map[string]any `json:"data"`
		Meta struct {
			RequestID string `json:"requestId"`
		} `json:"meta"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode success envelope: %v; body=%s", err, rec.Body.String())
	}
	headerID := rec.Header().Get(httpapi.RequestIDHeader)
	if headerID == "" || envelope.Meta.RequestID != headerID {
		t.Fatalf("meta.requestId = %q, header = %q", envelope.Meta.RequestID, headerID)
	}
	return envelope.Data
}

func assertNoteValidationError(t *testing.T, rec *httptest.ResponseRecorder, wantField, wantCode string) {
	t.Helper()
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400; body=%s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	envelope := decodeTestEnvelope(t, rec)
	for _, key := range []string{"data"} {
		if _, exists := envelope[key]; exists {
			t.Fatalf("400 envelope must not contain %q: %s", key, rec.Body.String())
		}
	}
	errorObject, ok := envelope["error"].(map[string]any)
	if !ok {
		t.Fatalf("missing error object: %s", rec.Body.String())
	}
	if errorObject["code"] != httpapi.CodeValidationError || errorObject["message"] != httpapi.MessageValidationError {
		t.Fatalf("400 error = %#v", errorObject)
	}
	if errorObject["requestId"] != rec.Header().Get(httpapi.RequestIDHeader) {
		t.Fatalf("error.requestId = %v, header = %q", errorObject["requestId"], rec.Header().Get(httpapi.RequestIDHeader))
	}
	details, ok := errorObject["details"].([]any)
	if !ok || len(details) == 0 {
		t.Fatalf("details = %#v, want non-empty array", errorObject["details"])
	}
	found := false
	for _, raw := range details {
		detail, ok := raw.(map[string]any)
		if !ok {
			t.Fatalf("detail entry = %#v, want object", raw)
		}
		if detail["field"] == wantField && detail["code"] == wantCode {
			if message, _ := detail["message"].(string); strings.TrimSpace(message) == "" {
				t.Fatalf("detail message is empty: %#v", detail)
			}
			found = true
		}
	}
	if !found {
		t.Fatalf("details = %#v, want field=%q code=%q", details, wantField, wantCode)
	}
}

func TestHandlerCreateSuccessUsesSessionOwnerAndTrimsTitle(t *testing.T) {
	created := time.Date(2025, 3, 4, 5, 6, 7, 0, time.UTC)
	store := &fakeStore{}
	var seenUserID int64
	var seenTitle, seenContent string
	store.createFn = func(_ context.Context, userID int64, title, content string) (Note, error) {
		seenUserID = userID
		seenTitle = title
		seenContent = content
		return Note{
			ID:        42,
			UserID:    userID,
			Title:     title,
			Content:   content,
			CreatedAt: created,
			UpdatedAt: created,
		}, nil
	}
	handler := NewHandler(store)
	body := `{"title":"  Judul  ","content":"  isi  ","id":999,"user_id":123,"unknown":"ignored"}`
	rec := serveWithRouter(handler, http.MethodPost, "/notes", body, 7, true)

	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201; body=%s", rec.Code, rec.Body.String())
	}
	if seenUserID != 7 || seenTitle != "Judul" || seenContent != "  isi  " {
		t.Fatalf("Create args = (%d, %q, %q), want (7, %q, %q)", seenUserID, seenTitle, seenContent, "Judul", "  isi  ")
	}
	if store.calls != 1 {
		t.Fatalf("store calls = %d, want 1", store.calls)
	}
	data := decodeNoteSuccessData(t, rec)
	if data["id"] != "42" || data["user_id"] != "7" || data["title"] != "Judul" || data["content"] != "  isi  " {
		t.Fatalf("data = %#v", data)
	}
}

func TestHandlerCreateValidationErrorsDoNotTouchStore(t *testing.T) {
	cases := []struct {
		name      string
		body      string
		wantField string
		wantCode  string
	}{
		{name: "malformed json", body: `{"title":`, wantField: FieldBody, wantCode: DetailCodeInvalidJSON},
		{name: "trailing data", body: `{"title":"a","content":"b"} {"x":1}`, wantField: FieldBody, wantCode: DetailCodeInvalidJSON},
		{name: "array body", body: `[{"title":"a","content":"b"}]`, wantField: FieldBody, wantCode: DetailCodeInvalidJSON},
		{name: "primitive body", body: `"text"`, wantField: FieldBody, wantCode: DetailCodeInvalidJSON},
		{name: "null body", body: `null`, wantField: FieldBody, wantCode: DetailCodeInvalidJSON},
		{name: "empty body", body: ``, wantField: FieldBody, wantCode: DetailCodeInvalidJSON},
		{name: "missing title", body: `{"content":"b"}`, wantField: FieldTitle, wantCode: httpapi.DetailCodeRequired},
		{name: "null title", body: `{"title":null,"content":"b"}`, wantField: FieldTitle, wantCode: httpapi.DetailCodeRequired},
		{name: "blank title", body: `{"title":" \t\n ","content":"b"}`, wantField: FieldTitle, wantCode: httpapi.DetailCodeRequired},
		{name: "wrong title type", body: `{"title":123,"content":"b"}`, wantField: FieldTitle, wantCode: DetailCodeInvalidType},
		{name: "nul in title", body: `{"title":"a\u0000b","content":"b"}`, wantField: FieldTitle, wantCode: DetailCodeInvalidValue},
		{name: "missing content", body: `{"title":"a"}`, wantField: FieldContent, wantCode: httpapi.DetailCodeRequired},
		{name: "null content", body: `{"title":"a","content":null}`, wantField: FieldContent, wantCode: httpapi.DetailCodeRequired},
		{name: "wrong content type", body: `{"title":"a","content":5}`, wantField: FieldContent, wantCode: DetailCodeInvalidType},
		{name: "nul in content", body: `{"title":"a","content":"x\u0000y"}`, wantField: FieldContent, wantCode: DetailCodeInvalidValue},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			store := &fakeStore{}
			handler := NewHandler(store)
			rec := serveWithRouter(handler, http.MethodPost, "/notes", tc.body, 7, true)

			assertNoteValidationError(t, rec, tc.wantField, tc.wantCode)
			if store.calls != 0 {
				t.Fatalf("store calls = %d, want 0", store.calls)
			}
		})
	}
}

func TestHandlerCreateMissingBothFieldsReportsBothDetails(t *testing.T) {
	store := &fakeStore{}
	rec := serveWithRouter(NewHandler(store), http.MethodPost, "/notes", `{}`, 7, true)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400; body=%s", rec.Code, rec.Body.String())
	}
	envelope := decodeTestEnvelope(t, rec)
	errorObject := envelope["error"].(map[string]any)
	details := errorObject["details"].([]any)
	if len(details) != 2 {
		t.Fatalf("details = %#v, want 2 entries", details)
	}
	if details[0].(map[string]any)["field"] != FieldTitle || details[1].(map[string]any)["field"] != FieldContent {
		t.Fatalf("details = %#v, want title then content", details)
	}
	if store.calls != 0 {
		t.Fatalf("store calls = %d, want 0", store.calls)
	}
}

func TestHandlerCreateEmptyContentAndUntrimmedContentAreValid(t *testing.T) {
	store := &fakeStore{}
	store.createFn = func(_ context.Context, userID int64, title, content string) (Note, error) {
		return Note{ID: 1, UserID: userID, Title: title, Content: content, CreatedAt: time.Unix(0, 0).UTC(), UpdatedAt: time.Unix(0, 0).UTC()}, nil
	}
	for _, content := range []string{"", "  padded  "} {
		rec := serveWithRouter(NewHandler(store), http.MethodPost, "/notes", `{"title":" ok ","content":"`+content+`"}`, 7, true)
		if rec.Code != http.StatusCreated {
			t.Fatalf("content %q status = %d, want 201; body=%s", content, rec.Code, rec.Body.String())
		}
		data := decodeNoteSuccessData(t, rec)
		if data["title"] != "ok" || data["content"] != content {
			t.Fatalf("data = %#v, want title ok and content %q", data, content)
		}
	}
}

func TestHandlerCreateUnexpectedErrorReturnsGeneric500(t *testing.T) {
	store := &fakeStore{}
	store.createFn = func(_ context.Context, _ int64, _, _ string) (Note, error) {
		return Note{}, errors.New("SECRET SQL INSERT INTO notes")
	}
	rec := serveWithRouter(NewHandler(store), http.MethodPost, "/notes", `{"title":"a","content":"b"}`, 7, true)

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500; body=%s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "SECRET") || strings.Contains(rec.Body.String(), "INSERT") {
		t.Fatalf("500 leaked internal detail: %s", rec.Body.String())
	}
	envelope := decodeTestEnvelope(t, rec)
	errorObject := envelope["error"].(map[string]any)
	if errorObject["code"] != httpapi.CodeInternalError || errorObject["message"] != httpapi.MessageInternalError {
		t.Fatalf("500 error = %#v", errorObject)
	}
}

func TestHandlerCreateMissingPrincipalFailsClosedBeforeDecode(t *testing.T) {
	store := &fakeStore{}
	rec := serveWithRouter(NewHandler(store), http.MethodPost, "/notes", `{malformed`, 7, false)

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
}

func TestHandlerUpdateSuccessTrimsTitleAndUsesSessionOwner(t *testing.T) {
	created := time.Date(2025, 3, 4, 5, 6, 7, 0, time.UTC)
	store := &fakeStore{}
	var seenUserID, seenNoteID int64
	var seenTitle, seenContent string
	store.updateFn = func(_ context.Context, userID, noteID int64, title, content string) (Note, error) {
		seenUserID = userID
		seenNoteID = noteID
		seenTitle = title
		seenContent = content
		return Note{
			ID:        noteID,
			UserID:    userID,
			Title:     title,
			Content:   content,
			CreatedAt: created,
			UpdatedAt: created.Add(time.Minute),
		}, nil
	}
	handler := NewHandler(store)
	body := `{"title":"  Baru  ","content":"  isi baru  ","id":999,"user_id":123}`
	rec := serveWithRouter(handler, http.MethodPut, "/notes/42", body, 7, true)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	if seenUserID != 7 || seenNoteID != 42 || seenTitle != "Baru" || seenContent != "  isi baru  " {
		t.Fatalf("Update args = (%d, %d, %q, %q)", seenUserID, seenNoteID, seenTitle, seenContent)
	}
	data := decodeNoteSuccessData(t, rec)
	if data["id"] != "42" || data["user_id"] != "7" || data["title"] != "Baru" || data["content"] != "  isi baru  " {
		t.Fatalf("data = %#v", data)
	}
}

func TestHandlerUpdateValidatesPayloadBeforeLookupAndMutation(t *testing.T) {
	store := &fakeStore{}
	store.updateFn = func(_ context.Context, _, _ int64, _, _ string) (Note, error) {
		return Note{}, errors.New("must not be called")
	}
	cases := []struct {
		name      string
		target    string
		body      string
		wantField string
		wantCode  string
	}{
		{name: "invalid payload with valid id", target: "/notes/42", body: `{"title":" ","content":"b"}`, wantField: FieldTitle, wantCode: httpapi.DetailCodeRequired},
		{name: "invalid payload with invalid id", target: "/notes/not-an-id", body: `{"title":"a"}`, wantField: FieldContent, wantCode: httpapi.DetailCodeRequired},
		{name: "malformed json", target: "/notes/42", body: `{`, wantField: FieldBody, wantCode: DetailCodeInvalidJSON},
		{name: "nul content", target: "/notes/42", body: `{"title":"a","content":"x\u0000y"}`, wantField: FieldContent, wantCode: DetailCodeInvalidValue},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := serveWithRouter(NewHandler(store), http.MethodPut, tc.target, tc.body, 7, true)
			assertNoteValidationError(t, rec, tc.wantField, tc.wantCode)
			if store.calls != 0 {
				t.Fatalf("store calls = %d, want 0", store.calls)
			}
		})
	}
}

func TestHandlerUpdateInvalidIDReturnsNotFoundWithoutStoreCall(t *testing.T) {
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
			rec := serveWithRouter(NewHandler(store), http.MethodPut, "/notes/"+raw, `{"title":"a","content":"b"}`, 7, true)
			assertTestNotFound(t, rec)
			if store.calls != 0 {
				t.Fatalf("store calls = %d, want 0 for invalid id", store.calls)
			}
		})
	}
}

func TestHandlerUpdateNotFoundAndForeignAreOpaque(t *testing.T) {
	store := &fakeStore{}
	var seenUserID, seenNoteID int64
	store.updateFn = func(_ context.Context, userID, noteID int64, _, _ string) (Note, error) {
		seenUserID = userID
		seenNoteID = noteID
		return Note{}, ErrNotFound
	}
	rec := serveWithRouter(NewHandler(store), http.MethodPut, "/notes/42", `{"title":"a","content":"b"}`, 7, true)

	assertTestNotFound(t, rec)
	if seenUserID != 7 || seenNoteID != 42 {
		t.Fatalf("store Update args = (%d, %d), want (7, 42)", seenUserID, seenNoteID)
	}
	if store.calls != 1 {
		t.Fatalf("store calls = %d, want 1", store.calls)
	}
}

func TestHandlerUpdateUnexpectedErrorReturnsGeneric500(t *testing.T) {
	store := &fakeStore{}
	store.updateFn = func(_ context.Context, _, _ int64, _, _ string) (Note, error) {
		return Note{}, errors.New("SECRET UPDATE SQL")
	}
	rec := serveWithRouter(NewHandler(store), http.MethodPut, "/notes/42", `{"title":"a","content":"b"}`, 7, true)
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500; body=%s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "SECRET") {
		t.Fatalf("500 leaked internal detail: %s", rec.Body.String())
	}
}

func TestHandlerDeleteSuccessReturnsOnlyID(t *testing.T) {
	store := &fakeStore{}
	var seenUserID, seenNoteID int64
	store.deleteFn = func(_ context.Context, userID, noteID int64) (int64, error) {
		seenUserID = userID
		seenNoteID = noteID
		return noteID, nil
	}
	rec := serveWithRouter(NewHandler(store), http.MethodDelete, "/notes/42", "", 7, true)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	if seenUserID != 7 || seenNoteID != 42 {
		t.Fatalf("store Delete args = (%d, %d), want (7, 42)", seenUserID, seenNoteID)
	}
	if store.calls != 1 {
		t.Fatalf("store calls = %d, want 1", store.calls)
	}
	data := decodeNoteSuccessData(t, rec)
	if len(data) != 1 || data["id"] != "42" {
		t.Fatalf("data = %#v, want only id 42", data)
	}
}

func TestHandlerDeleteInvalidIDReturnsNotFoundWithoutStoreCall(t *testing.T) {
	for _, raw := range []string{"abc", "0", "-1", "999999999999999999999999999999"} {
		t.Run(raw, func(t *testing.T) {
			store := &fakeStore{}
			rec := serveWithRouter(NewHandler(store), http.MethodDelete, "/notes/"+raw, "", 7, true)
			assertTestNotFound(t, rec)
			if store.calls != 0 {
				t.Fatalf("store calls = %d, want 0 for invalid id", store.calls)
			}
		})
	}
}

func TestHandlerDeleteNotFoundAndForeignAreOpaque(t *testing.T) {
	store := &fakeStore{}
	var seenUserID, seenNoteID int64
	store.deleteFn = func(_ context.Context, userID, noteID int64) (int64, error) {
		seenUserID = userID
		seenNoteID = noteID
		return 0, ErrNotFound
	}
	rec := serveWithRouter(NewHandler(store), http.MethodDelete, "/notes/42", "", 7, true)

	assertTestNotFound(t, rec)
	if seenUserID != 7 || seenNoteID != 42 {
		t.Fatalf("store Delete args = (%d, %d), want (7, 42)", seenUserID, seenNoteID)
	}
	if store.calls != 1 {
		t.Fatalf("store calls = %d, want 1", store.calls)
	}
}

func TestHandlerDeleteUnexpectedErrorReturnsGeneric500(t *testing.T) {
	store := &fakeStore{}
	store.deleteFn = func(_ context.Context, _, _ int64) (int64, error) {
		return 0, errors.New("SECRET DELETE SQL")
	}
	rec := serveWithRouter(NewHandler(store), http.MethodDelete, "/notes/42", "", 7, true)
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500; body=%s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "SECRET") {
		t.Fatalf("500 leaked internal detail: %s", rec.Body.String())
	}
}

func TestHandlerMutationMissingPrincipalFailsClosedBeforeDecodeOrIDParsing(t *testing.T) {
	for _, tc := range []struct {
		name   string
		method string
		target string
		body   string
	}{
		{name: "create bad body", method: http.MethodPost, target: "/notes", body: `{`},
		{name: "update bad body invalid id", method: http.MethodPut, target: "/notes/not-an-id", body: `{`},
		{name: "delete invalid id", method: http.MethodDelete, target: "/notes/not-an-id"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store := &fakeStore{}
			rec := serveWithRouter(NewHandler(store), tc.method, tc.target, tc.body, 7, false)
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
