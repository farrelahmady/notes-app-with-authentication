package notes

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"peo.local/app/internal/auth"
	"peo.local/app/internal/httpapi"
)

func TestNormalizeSearchQueryTrimEmptyAndLength(t *testing.T) {
	cases := []struct {
		name     string
		raw      string
		want     string
		wantCode string
	}{
		{name: "absent empty", raw: "", want: ""},
		{name: "ascii whitespace", raw: " \t\n\r ", want: ""},
		{name: "unicode whitespace", raw: "\u00a0\u2003\u3000", want: ""},
		{name: "trim ascii", raw: "  hello  ", want: "hello"},
		{name: "trim unicode", raw: "\u00a0isi\u2003", want: "isi"},
		{name: "exactly 100 ascii", raw: strings.Repeat("a", 100), want: strings.Repeat("a", 100)},
		{name: "exactly 100 multibyte", raw: strings.Repeat("é", 100), want: strings.Repeat("é", 100)},
		{name: "trimmed 100 surrounded by whitespace", raw: " \t" + strings.Repeat("a", 100) + "\u00a0", want: strings.Repeat("a", 100)},
		{name: "101 ascii", raw: strings.Repeat("a", 101), wantCode: httpapi.DetailCodeMaxLength},
		{name: "101 multibyte", raw: strings.Repeat("é", 101), wantCode: httpapi.DetailCodeMaxLength},
		{name: "101 after trim", raw: "  " + strings.Repeat("a", 101) + "  ", wantCode: httpapi.DetailCodeMaxLength},
		{name: "invalid utf8", raw: "bad\xffquery", wantCode: DetailCodeInvalidValue},
		{name: "nul byte", raw: "a\x00b", wantCode: DetailCodeInvalidValue},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, apiErr := normalizeSearchQuery(tc.raw)
			if tc.wantCode != "" {
				if apiErr == nil {
					t.Fatalf("normalizeSearchQuery(%q) error = nil, want code %s", tc.raw, tc.wantCode)
				}
				if apiErr.Status != http.StatusBadRequest || apiErr.Code != httpapi.CodeValidationError {
					t.Fatalf("error = (%d, %s), want 400 VALIDATION_ERROR", apiErr.Status, apiErr.Code)
				}
				if len(apiErr.Details) != 1 || apiErr.Details[0].Field != FieldQuery || apiErr.Details[0].Code != tc.wantCode {
					t.Fatalf("details = %#v, want field=%q code=%q", apiErr.Details, FieldQuery, tc.wantCode)
				}
				if strings.TrimSpace(apiErr.Details[0].Message) == "" {
					t.Fatalf("detail message is empty: %#v", apiErr.Details[0])
				}
				if strings.Contains(apiErr.Details[0].Message, tc.raw) && tc.raw != "" {
					t.Fatalf("detail message echoed input: %#v", apiErr.Details[0])
				}
				return
			}
			if apiErr != nil {
				t.Fatalf("normalizeSearchQuery(%q) error = %v, want nil", tc.raw, apiErr)
			}
			if got != tc.want {
				t.Fatalf("normalizeSearchQuery(%q) = %q, want %q", tc.raw, got, tc.want)
			}
		})
	}
}

func TestEscapeLikeAndSearchPattern(t *testing.T) {
	cases := []struct {
		name        string
		query       string
		wantEscaped string
		wantPattern string
	}{
		{name: "plain", query: "abc", wantEscaped: "abc", wantPattern: "%abc%"},
		{name: "backslash first", query: `a\b`, wantEscaped: `a\\b`, wantPattern: `%a\\b%`},
		{name: "percent", query: "50%", wantEscaped: `50\%`, wantPattern: `%50\%%`},
		{name: "underscore", query: "a_b", wantEscaped: `a\_b`, wantPattern: `%a\_b%`},
		{name: "combined metacharacters", query: `50%_off\path`, wantEscaped: `50\%\_off\\path`, wantPattern: `%50\%\_off\\path%`},
		{name: "unicode preserved", query: "é_%", wantEscaped: `é\_\%`, wantPattern: `%é\_\%%`},
		{name: "sql quote and comment untouched", query: `O'Brien; DROP TABLE notes;--`, wantEscaped: `O'Brien; DROP TABLE notes;--`, wantPattern: `%O'Brien; DROP TABLE notes;--%`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := EscapeLike(tc.query); got != tc.wantEscaped {
				t.Fatalf("EscapeLike(%q) = %q, want %q", tc.query, got, tc.wantEscaped)
			}
			if got := SearchPattern(tc.query); got != tc.wantPattern {
				t.Fatalf("SearchPattern(%q) = %q, want %q", tc.query, got, tc.wantPattern)
			}
		})
	}
}

type fakeSearchStore struct {
	*fakeStore
	searchCalls int
	searchFn    func(ctx context.Context, userID int64, pattern string) ([]Note, error)
}

func (f *fakeSearchStore) Search(ctx context.Context, userID int64, pattern string) ([]Note, error) {
	f.searchCalls++
	if f.searchFn != nil {
		return f.searchFn(ctx, userID, pattern)
	}
	return nil, errors.New("unexpected Search call")
}

func TestHandlerListSearchUsesSessionOwnerAndEscapedPattern(t *testing.T) {
	created := time.Date(2025, 3, 4, 5, 6, 7, 0, time.UTC)
	base := &fakeStore{}
	store := &fakeSearchStore{fakeStore: base}
	var seenUserID int64
	var seenPattern string
	store.searchFn = func(_ context.Context, userID int64, pattern string) ([]Note, error) {
		seenUserID = userID
		seenPattern = pattern
		return []Note{{
			ID:        42,
			UserID:    userID,
			Title:     "50%_off",
			Content:   `path\to`,
			CreatedAt: created,
			UpdatedAt: created,
		}}, nil
	}
	handler := NewHandler(store)
	target := "/api/v1/notes?" + url.Values{"q": {" 50%_off\\ "}}.Encode()
	rec := httptest.NewRecorder()

	handler.List(rec, requestWithPrincipal(http.MethodGet, target, 7))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	if seenUserID != 7 {
		t.Fatalf("Search userID = %d, want 7", seenUserID)
	}
	if want := `%50\%\_off\\%`; seenPattern != want {
		t.Fatalf("Search pattern = %q, want %q", seenPattern, want)
	}
	if store.searchCalls != 1 || base.calls != 0 {
		t.Fatalf("calls: search=%d list=%d, want 1 search and 0 list", store.searchCalls, base.calls)
	}
	var envelope struct {
		Data []map[string]any `json:"data"`
		Meta struct {
			RequestID string `json:"requestId"`
		} `json:"meta"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(envelope.Data) != 1 || envelope.Data[0]["id"] != "42" || envelope.Data[0]["user_id"] != "7" {
		t.Fatalf("data = %#v", envelope.Data)
	}
	if envelope.Meta.RequestID != rec.Header().Get(httpapi.RequestIDHeader) {
		t.Fatalf("meta.requestId = %q, header = %q", envelope.Meta.RequestID, rec.Header().Get(httpapi.RequestIDHeader))
	}
}

func TestHandlerListSearchNoMatchesReturnsEmptyArray(t *testing.T) {
	base := &fakeStore{}
	store := &fakeSearchStore{fakeStore: base}
	store.searchFn = func(_ context.Context, _ int64, _ string) ([]Note, error) {
		return nil, nil
	}
	handler := NewHandler(store)
	rec := httptest.NewRecorder()

	handler.List(rec, requestWithPrincipal(http.MethodGet, "/api/v1/notes?q=missing", 7))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	if store.searchCalls != 1 {
		t.Fatalf("search calls = %d, want 1", store.searchCalls)
	}
	var envelope struct {
		Data json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if strings.TrimSpace(string(envelope.Data)) != "[]" {
		t.Fatalf("data = %s, want []", string(envelope.Data))
	}
}

func TestHandlerListEmptyAndWhitespaceQUseNormalList(t *testing.T) {
	for _, target := range []string{
		"/api/v1/notes",
		"/api/v1/notes?q=",
		"/api/v1/notes?q=%20%09",
		"/api/v1/notes?q=%C2%A0%E2%80%83",
	} {
		t.Run(target, func(t *testing.T) {
			created := time.Date(2025, 3, 4, 5, 6, 7, 0, time.UTC)
			base := &fakeStore{}
			var seenUserID int64
			base.listFn = func(_ context.Context, userID int64) ([]Note, error) {
				seenUserID = userID
				return []Note{{
					ID:        1,
					UserID:    userID,
					Title:     "Normal",
					Content:   "List",
					CreatedAt: created,
					UpdatedAt: created,
				}}, nil
			}
			store := &fakeSearchStore{fakeStore: base}
			rec := httptest.NewRecorder()

			NewHandler(store).List(rec, requestWithPrincipal(http.MethodGet, target, 7))

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
			}
			if base.calls != 1 || store.searchCalls != 0 {
				t.Fatalf("calls: list=%d search=%d, want 1 list and 0 search", base.calls, store.searchCalls)
			}
			if seenUserID != 7 {
				t.Fatalf("List userID = %d, want 7", seenUserID)
			}
		})
	}
}

func TestHandlerListSearchValidationErrorsDoNotTouchStore(t *testing.T) {
	cases := []struct {
		name      string
		target    string
		wantCode  string
		wantField string
	}{
		{
			name:      "101 ascii",
			target:    "/api/v1/notes?" + url.Values{"q": {strings.Repeat("a", 101)}}.Encode(),
			wantCode:  httpapi.DetailCodeMaxLength,
			wantField: FieldQuery,
		},
		{
			name:      "101 multibyte",
			target:    "/api/v1/notes?" + url.Values{"q": {strings.Repeat("é", 101)}}.Encode(),
			wantCode:  httpapi.DetailCodeMaxLength,
			wantField: FieldQuery,
		},
		{
			name:      "101 after trim",
			target:    "/api/v1/notes?" + url.Values{"q": {"  " + strings.Repeat("a", 101) + "  "}}.Encode(),
			wantCode:  httpapi.DetailCodeMaxLength,
			wantField: FieldQuery,
		},
		{
			name:      "invalid utf8",
			target:    "/api/v1/notes?q=%FF",
			wantCode:  DetailCodeInvalidValue,
			wantField: FieldQuery,
		},
		{
			name:      "nul byte",
			target:    "/api/v1/notes?q=a%00b",
			wantCode:  DetailCodeInvalidValue,
			wantField: FieldQuery,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			base := &fakeStore{}
			store := &fakeSearchStore{fakeStore: base}
			rec := httptest.NewRecorder()

			NewHandler(store).List(rec, requestWithPrincipal(http.MethodGet, tc.target, 7))

			assertNoteValidationError(t, rec, tc.wantField, tc.wantCode)
			if base.calls != 0 || store.searchCalls != 0 {
				t.Fatalf("calls: list=%d search=%d, want 0", base.calls, store.searchCalls)
			}
			envelope := decodeTestEnvelope(t, rec)
			if _, hasData := envelope["data"]; hasData {
				t.Fatalf("400 must not include data: %s", rec.Body.String())
			}
		})
	}
}

func TestHandlerListSearchExactly100CodePointsAccepted(t *testing.T) {
	for _, query := range []string{strings.Repeat("a", 100), strings.Repeat("é", 100)} {
		t.Run(query[:1], func(t *testing.T) {
			base := &fakeStore{}
			store := &fakeSearchStore{fakeStore: base}
			store.searchFn = func(_ context.Context, _ int64, pattern string) ([]Note, error) {
				if !strings.HasPrefix(pattern, "%") || !strings.HasSuffix(pattern, "%") {
					t.Fatalf("pattern %q missing wildcards", pattern)
				}
				return []Note{}, nil
			}
			rec := httptest.NewRecorder()
			target := "/api/v1/notes?" + url.Values{"q": {query}}.Encode()

			NewHandler(store).List(rec, requestWithPrincipal(http.MethodGet, target, 7))

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
			}
			if store.searchCalls != 1 {
				t.Fatalf("search calls = %d, want 1", store.searchCalls)
			}
		})
	}
}

func TestHandlerListSearchUnauthenticatedWinsOverInvalidQ(t *testing.T) {
	for _, target := range []string{
		"/api/v1/notes?" + url.Values{"q": {strings.Repeat("a", 101)}}.Encode(),
		"/api/v1/notes?q=%FF",
	} {
		t.Run(target, func(t *testing.T) {
			base := &fakeStore{}
			store := &fakeSearchStore{fakeStore: base}
			req := httptest.NewRequest(http.MethodGet, target, nil)
			rec := httptest.NewRecorder()

			NewHandler(store).List(rec, req)

			if rec.Code != http.StatusUnauthorized {
				t.Fatalf("status = %d, want 401; body=%s", rec.Code, rec.Body.String())
			}
			envelope := decodeTestEnvelope(t, rec)
			errorObject := envelope["error"].(map[string]any)
			if errorObject["code"] != httpapi.CodeUnauthorized {
				t.Fatalf("error.code = %v, want UNAUTHORIZED", errorObject["code"])
			}
			if base.calls != 0 || store.searchCalls != 0 {
				t.Fatalf("calls: list=%d search=%d, want 0", base.calls, store.searchCalls)
			}
		})
	}
}

func TestHandlerListSearchStoreErrorReturnsGeneric500(t *testing.T) {
	base := &fakeStore{}
	store := &fakeSearchStore{fakeStore: base}
	store.searchFn = func(_ context.Context, _ int64, _ string) ([]Note, error) {
		return nil, errors.New("SECRET SQL SELECT title FROM notes")
	}
	rec := httptest.NewRecorder()

	NewHandler(store).List(rec, requestWithPrincipal(http.MethodGet, "/api/v1/notes?q=alpha", 7))

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500; body=%s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "SECRET") || strings.Contains(rec.Body.String(), "SELECT") {
		t.Fatalf("500 leaked internal detail: %s", rec.Body.String())
	}
	envelope := decodeTestEnvelope(t, rec)
	errorObject := envelope["error"].(map[string]any)
	if errorObject["code"] != httpapi.CodeInternalError {
		t.Fatalf("error.code = %v, want INTERNAL_ERROR", errorObject["code"])
	}
}

func TestHandlerListSearchRequiresSearchCapableStore(t *testing.T) {
	base := &fakeStore{}
	rec := httptest.NewRecorder()

	NewHandler(base).List(rec, requestWithPrincipal(http.MethodGet, "/api/v1/notes?q=alpha", 7))

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500; body=%s", rec.Code, rec.Body.String())
	}
	if base.calls != 0 {
		t.Fatalf("list calls = %d, want 0", base.calls)
	}
	envelope := decodeTestEnvelope(t, rec)
	errorObject := envelope["error"].(map[string]any)
	if errorObject["code"] != httpapi.CodeInternalError {
		t.Fatalf("error.code = %v, want INTERNAL_ERROR", errorObject["code"])
	}
}

func TestHandlerListSearchPrincipalFromContext(t *testing.T) {
	// Verify the handler only uses the principal stored by auth middleware and
	// ignores any client attempt to alter ownership through the query string.
	base := &fakeStore{}
	store := &fakeSearchStore{fakeStore: base}
	var seenUserID int64
	store.searchFn = func(_ context.Context, userID int64, _ string) ([]Note, error) {
		seenUserID = userID
		return []Note{}, nil
	}
	req := httptest.NewRequest(http.MethodGet, "/api/v1/notes?q=alpha&user_id=999", nil)
	req = req.WithContext(auth.WithPrincipal(req.Context(), auth.Principal{UserID: 7, SessionID: 99}))
	rec := httptest.NewRecorder()

	NewHandler(store).List(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	if seenUserID != 7 {
		t.Fatalf("Search userID = %d, want session user 7", seenUserID)
	}
}
