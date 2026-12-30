package tests

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"peo.local/app/internal/auth/session"
	"peo.local/app/internal/httpapi"
	"peo.local/app/internal/notes"
)

func notesSearchListFromResponse(t *testing.T, body []byte) []notesReadNoteJSON {
	t.Helper()
	var envelope notesReadEnvelope
	if err := json.Unmarshal(body, &envelope); err != nil {
		t.Fatalf("decode response envelope: %v; body=%s", err, string(body))
	}
	var list []notesReadNoteJSON
	if err := json.Unmarshal(envelope.Data, &list); err != nil {
		t.Fatalf("decode note list: %v; data=%s", err, string(envelope.Data))
	}
	if list == nil {
		t.Fatalf("data = null, want JSON array")
	}
	return list
}

func notesSearchIDs(list []notesReadNoteJSON) []string {
	ids := make([]string, len(list))
	for i, item := range list {
		ids[i] = item.ID
	}
	return ids
}

func notesSearchIDsFromIDs(ids []int64) []string {
	out := make([]string, len(ids))
	for i, id := range ids {
		out[i] = strconv.FormatInt(id, 10)
	}
	return out
}

func notesSearchAssertIDs(t *testing.T, list []notesReadNoteJSON, want ...int64) {
	t.Helper()
	if len(list) != len(want) {
		t.Fatalf("result len = %d, want %d: %+v", len(list), len(want), list)
	}
	wantSet := make(map[string]int, len(want))
	for _, id := range want {
		wantSet[strconv.FormatInt(id, 10)] = 1
	}
	for _, item := range list {
		if wantSet[item.ID] == 0 {
			t.Fatalf("unexpected note in result: %+v (want ids %v)", item, want)
		}
		wantSet[item.ID]--
		if wantSet[item.ID] < 0 {
			t.Fatalf("duplicate note in result: %+v", item)
		}
	}
}

func TestNotesSearchAPIAcceptanceListRegressionMatchOrderAndIsolationIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := newNotesReadTestRouter(ctx, db)
	repo := notes.NewPostgresStore(db)

	owner := createNotesTestUser(t, ctx, db, "notes.search.owner")
	other := createNotesTestUser(t, ctx, db, "notes.search.other")
	ownerToken, _ := createNotesReadTestSession(t, ctx, db, owner.ID, time.Now().UTC().Add(time.Hour))
	otherToken, _ := createNotesReadTestSession(t, ctx, db, other.ID, time.Now().UTC().Add(time.Hour))
	ownerID := strconv.FormatInt(owner.ID, 10)

	createPinned := func(userID int64, title, content string, updatedAt time.Time) notes.Note {
		t.Helper()
		note, err := repo.Create(ctx, userID, title, content)
		if err != nil {
			t.Fatalf("create note %q: %v", title, err)
		}
		if _, err := db.ExecContext(ctx, `UPDATE notes SET updated_at = $2 WHERE id = $1`, note.ID, updatedAt); err != nil {
			t.Fatalf("pin updated_at for note %d: %v", note.ID, err)
		}
		return note
	}

	n1 := createPinned(owner.ID, "Alpha title only", "nothing", time.Date(2025, 1, 1, 10, 0, 0, 0, time.UTC))
	n2 := createPinned(owner.ID, "Second", "has alpha inside", time.Date(2025, 1, 1, 12, 0, 0, 0, time.UTC))
	n3 := createPinned(owner.ID, "ALPHA both", "also Alpha content", time.Date(2025, 1, 1, 11, 0, 0, 0, time.UTC))
	n4 := createPinned(owner.ID, "Unrelated", "zzz", time.Date(2025, 1, 1, 9, 0, 0, 0, time.UTC))
	otherNote := createPinned(other.ID, "Secret Alpha Other", "rahasia alpha other", time.Date(2030, 1, 1, 0, 0, 0, 0, time.UTC))

	wantNormal := []int64{n2.ID, n3.ID, n1.ID, n4.ID}

	// Normal list without q is unchanged: same order, shape, and owner scope.
	rec := performNotesReadRequest(router, "/api/v1/notes", ownerToken, true)
	if rec.Code != http.StatusOK {
		t.Fatalf("normal list status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	headerID := assertNotesReadSuccessHeaders(t, rec)
	normalEnvelope := decodeNotesReadEnvelope(t, rec)
	if normalEnvelope.Meta.RequestID != headerID {
		t.Fatalf("normal meta.requestId = %q, header = %q", normalEnvelope.Meta.RequestID, headerID)
	}
	var normalList []notesReadNoteJSON
	if err := json.Unmarshal(normalEnvelope.Data, &normalList); err != nil {
		t.Fatalf("decode normal list: %v", err)
	}
	if got := notesSearchIDs(normalList); strings.Join(got, ",") != strings.Join(notesSearchIDsFromIDs(wantNormal), ",") {
		t.Fatalf("normal list order = %v, want %v", got, wantNormal)
	}
	for _, item := range normalList {
		if item.UserID != ownerID {
			t.Fatalf("normal list item user_id = %q, want %q", item.UserID, ownerID)
		}
	}

	// Empty and whitespace-only q behave exactly like the normal list.
	for _, rawQ := range []string{"", "   ", "\u00a0\u2003"} {
		target := "/api/v1/notes?q=" + url.QueryEscape(rawQ)
		rec := performNotesReadRequest(router, target, ownerToken, true)
		if rec.Code != http.StatusOK {
			t.Fatalf("q=%q status = %d, want 200; body=%s", rawQ, rec.Code, rec.Body.String())
		}
		assertNotesReadSuccessHeaders(t, rec)
		list := notesSearchListFromResponse(t, rec.Body.Bytes())
		if len(list) != len(wantNormal) {
			t.Fatalf("q=%q list len = %d, want %d", rawQ, len(list), len(wantNormal))
		}
		for i, wantID := range wantNormal {
			if list[i].ID != strconv.FormatInt(wantID, 10) {
				t.Fatalf("q=%q list[%d].id = %q, want %d", rawQ, i, list[i].ID, wantID)
			}
		}
	}

	// Trimmed case-insensitive search matches title or content, keeps order,
	// and returns a note matching both fields exactly once.
	target := "/api/v1/notes?" + url.Values{"q": {"  AlPhA  "}}.Encode()
	rec = performNotesReadRequest(router, target, ownerToken, true)
	if rec.Code != http.StatusOK {
		t.Fatalf("search status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	headerID = assertNotesReadSuccessHeaders(t, rec)
	searchEnvelope := decodeNotesReadEnvelope(t, rec)
	if searchEnvelope.Meta.RequestID != headerID {
		t.Fatalf("search meta.requestId = %q, header = %q", searchEnvelope.Meta.RequestID, headerID)
	}
	searchList := notesSearchListFromResponse(t, rec.Body.Bytes())
	wantSearch := []int64{n2.ID, n3.ID, n1.ID}
	if len(searchList) != len(wantSearch) {
		t.Fatalf("search len = %d, want %d: %+v", len(searchList), len(wantSearch), searchList)
	}
	for i, wantID := range wantSearch {
		if searchList[i].ID != strconv.FormatInt(wantID, 10) {
			t.Fatalf("search[%d].id = %q, want %d", i, searchList[i].ID, wantID)
		}
		if searchList[i].UserID != ownerID {
			t.Fatalf("search[%d].user_id = %q, want %q", i, searchList[i].UserID, ownerID)
		}
	}

	// No match returns 200 with [] (not 404 or null).
	rec = performNotesReadRequest(router, "/api/v1/notes?"+url.Values{"q": {"zzz-no-match"}}.Encode(), ownerToken, true)
	if rec.Code != http.StatusOK {
		t.Fatalf("no-match status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	noMatchList := notesSearchListFromResponse(t, rec.Body.Bytes())
	if len(noMatchList) != 0 {
		t.Fatalf("no-match list = %+v, want empty", noMatchList)
	}

	// Owner cannot see or probe the other user's matching note.
	rec = performNotesReadRequest(router, "/api/v1/notes?"+url.Values{"q": {"rahasia"}}.Encode(), ownerToken, true)
	if rec.Code != http.StatusOK {
		t.Fatalf("foreign-only match status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	foreignOnly := notesSearchListFromResponse(t, rec.Body.Bytes())
	if len(foreignOnly) != 0 {
		t.Fatalf("owner search leaked other user's note: %+v", foreignOnly)
	}

	// The other user sees only their own single matching note even though it
	// matches in both title and content.
	rec = performNotesReadRequest(router, "/api/v1/notes?"+url.Values{"q": {"alpha"}}.Encode(), otherToken, true)
	if rec.Code != http.StatusOK {
		t.Fatalf("other search status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	otherList := notesSearchListFromResponse(t, rec.Body.Bytes())
	notesSearchAssertIDs(t, otherList, otherNote.ID)
	if otherList[0].UserID != strconv.FormatInt(other.ID, 10) {
		t.Fatalf("other search user_id = %q, want %d", otherList[0].UserID, other.ID)
	}
	rec = performNotesReadRequest(router, "/api/v1/notes?"+url.Values{"q": {"title only"}}.Encode(), otherToken, true)
	if rec.Code != http.StatusOK {
		t.Fatalf("other no-match status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	if leaked := notesSearchListFromResponse(t, rec.Body.Bytes()); len(leaked) != 0 {
		t.Fatalf("other search leaked owner note: %+v", leaked)
	}

	// Client-supplied user_id cannot alter ownership; search still uses the
	// session user.
	rec = performNotesReadRequest(
		router,
		"/api/v1/notes?"+url.Values{"q": {"alpha"}, "user_id": {strconv.FormatInt(other.ID, 10)}}.Encode(),
		ownerToken,
		true,
	)
	if rec.Code != http.StatusOK {
		t.Fatalf("user_id injection status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	injected := notesSearchListFromResponse(t, rec.Body.Bytes())
	if len(injected) != len(wantSearch) {
		t.Fatalf("user_id injection len = %d, want %d: %+v", len(injected), len(wantSearch), injected)
	}
	for _, item := range injected {
		if item.UserID != ownerID {
			t.Fatalf("user_id injection returned foreign item: %+v", item)
		}
	}
}

func TestNotesSearchAPIAcceptanceLiteralWildcardsAndSQLMetacharactersIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := newNotesReadTestRouter(ctx, db)
	repo := notes.NewPostgresStore(db)

	owner := createNotesTestUser(t, ctx, db, "notes.search.literal.owner")
	token, _ := createNotesReadTestSession(t, ctx, db, owner.ID, time.Now().UTC().Add(time.Hour))

	mustCreate := func(title, content string) notes.Note {
		t.Helper()
		note, err := repo.Create(ctx, owner.ID, title, content)
		if err != nil {
			t.Fatalf("create note %q: %v", title, err)
		}
		return note
	}

	nPercent := mustCreate("Diskon 50% saja", "promo")
	_ = mustCreate("Diskon 500 saja", "promo")
	nUnderscore := mustCreate("nama_file.txt", "isi")
	_ = mustCreate("namafile.txt", "isi")
	nBackslash := mustCreate(`Lokasi C:\temp`, "path")
	_ = mustCreate("Lokasi C:temp", "path")
	nQuote := mustCreate("Kutip O'Brien; DROP TABLE notes;--", `isi "kutip" 'tunggal'`)

	cases := []struct {
		name  string
		query string
		want  []int64
	}{
		{name: "percent literal", query: "%", want: []int64{nPercent.ID}},
		{name: "underscore literal", query: "_", want: []int64{nUnderscore.ID}},
		{name: "backslash literal", query: `\`, want: []int64{nBackslash.ID}},
		{name: "percent with number", query: "50%", want: []int64{nPercent.ID}},
		{name: "backslash path", query: `C:\temp`, want: []int64{nBackslash.ID}},
		{name: "sql quote and comment", query: `O'Brien; DROP TABLE notes;--`, want: []int64{nQuote.ID}},
		{name: "sql injection attempt no match", query: `'; DROP TABLE notes; --`, want: nil},
		{name: "wildcard injection attempt no match", query: `%' OR '1'='1`, want: nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			target := "/api/v1/notes?" + url.Values{"q": {tc.query}}.Encode()
			rec := performNotesReadRequest(router, target, token, true)
			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
			}
			list := notesSearchListFromResponse(t, rec.Body.Bytes())
			notesSearchAssertIDs(t, list, tc.want...)
		})
	}

	var remaining int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM notes WHERE user_id = $1`, owner.ID).Scan(&remaining); err != nil {
		t.Fatalf("count owner notes: %v", err)
	}
	if remaining != 7 {
		t.Fatalf("remaining notes = %d, want 7; SQL metacharacters must not alter data", remaining)
	}
}

func TestNotesSearchAPIAcceptanceValidationBoundaryAndAuthOrderIntegration(t *testing.T) {
	ctx, db := newStoreTestDB(t)
	router := newNotesReadTestRouter(ctx, db)
	repo := notes.NewPostgresStore(db)

	owner := createNotesTestUser(t, ctx, db, "notes.search.validation.owner")
	token, _ := createNotesReadTestSession(t, ctx, db, owner.ID, time.Now().UTC().Add(time.Hour))

	nRunes, err := repo.Create(ctx, owner.ID, strings.Repeat("é", 100), "unicode title")
	if err != nil {
		t.Fatalf("create unicode note: %v", err)
	}
	nASCII, err := repo.Create(ctx, owner.ID, "ascii title", strings.Repeat("a", 100))
	if err != nil {
		t.Fatalf("create ascii note: %v", err)
	}

	// Exactly 100 code points after trimming is accepted; multibyte input is
	// counted by code point rather than byte length.
	for _, tc := range []struct {
		query string
		want  []int64
	}{
		{query: strings.Repeat("é", 100), want: []int64{nRunes.ID}},
		{query: "  " + strings.Repeat("a", 100) + "  ", want: []int64{nASCII.ID}},
	} {
		target := "/api/v1/notes?" + url.Values{"q": {tc.query}}.Encode()
		rec := performNotesReadRequest(router, target, token, true)
		if rec.Code != http.StatusOK {
			t.Fatalf("100 code point q status = %d, want 200; body=%s", rec.Code, rec.Body.String())
		}
		list := notesSearchListFromResponse(t, rec.Body.Bytes())
		notesSearchAssertIDs(t, list, tc.want...)
	}

	assertSearch400 := func(t *testing.T, target, wantCode string) {
		t.Helper()
		rec := performNotesReadRequest(router, target, token, true)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("status = %d, want 400; body=%s", rec.Code, rec.Body.String())
		}
		if got := rec.Header().Get("Content-Type"); got != "application/json" {
			t.Fatalf("Content-Type = %q, want application/json", got)
		}
		if got := rec.Header().Get("Cache-Control"); got != "no-store" {
			t.Fatalf("Cache-Control = %q, want no-store", got)
		}
		headerID := rec.Header().Get(httpapi.RequestIDHeader)
		if len(headerID) != 32 {
			t.Fatalf("X-Request-ID = %q, want 32 chars", headerID)
		}
		envelope := decodeRegisterJSON(t, rec.Body.Bytes())
		if len(envelope) != 1 {
			t.Fatalf("400 envelope keys = %v, want only error", envelope)
		}
		if _, hasData := envelope["data"]; hasData {
			t.Fatalf("400 envelope must not contain data: %s", rec.Body.String())
		}
		errorObject, ok := envelope["error"].(map[string]any)
		if !ok {
			t.Fatalf("400 missing error object: %s", rec.Body.String())
		}
		if errorObject["code"] != httpapi.CodeValidationError || errorObject["message"] != httpapi.MessageValidationError {
			t.Fatalf("400 error = %#v", errorObject)
		}
		if errorObject["requestId"] != headerID {
			t.Fatalf("error.requestId = %v, want %q", errorObject["requestId"], headerID)
		}
		details, ok := errorObject["details"].([]any)
		if !ok || len(details) == 0 {
			t.Fatalf("400 details = %#v, want non-empty array", errorObject["details"])
		}
		found := false
		for _, raw := range details {
			detail, ok := raw.(map[string]any)
			if !ok {
				t.Fatalf("detail = %#v, want object", raw)
			}
			if detail["field"] == notes.FieldQuery && detail["code"] == wantCode {
				if message, _ := detail["message"].(string); strings.TrimSpace(message) == "" {
					t.Fatalf("detail message is empty: %#v", detail)
				}
				found = true
			}
		}
		if !found {
			t.Fatalf("details = %#v, want field=%q code=%q", details, notes.FieldQuery, wantCode)
		}
	}

	for _, tc := range []struct {
		name     string
		target   string
		wantCode string
	}{
		{
			name:     "101 ascii",
			target:   "/api/v1/notes?" + url.Values{"q": {strings.Repeat("a", 101)}}.Encode(),
			wantCode: httpapi.DetailCodeMaxLength,
		},
		{
			name:     "101 multibyte",
			target:   "/api/v1/notes?" + url.Values{"q": {strings.Repeat("é", 101)}}.Encode(),
			wantCode: httpapi.DetailCodeMaxLength,
		},
		{
			name:     "101 after trim",
			target:   "/api/v1/notes?" + url.Values{"q": {"  " + strings.Repeat("a", 101) + "  "}}.Encode(),
			wantCode: httpapi.DetailCodeMaxLength,
		},
		{
			name:     "invalid utf8 ff",
			target:   "/api/v1/notes?q=%FF",
			wantCode: notes.DetailCodeInvalidValue,
		},
		{
			name:     "invalid utf8 truncated sequence",
			target:   "/api/v1/notes?q=%C3%28",
			wantCode: notes.DetailCodeInvalidValue,
		},
		{
			name:     "nul byte",
			target:   "/api/v1/notes?q=a%00b",
			wantCode: notes.DetailCodeInvalidValue,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			assertSearch400(t, tc.target, tc.wantCode)
		})
	}

	// Invalid sessions always get 401 before q validation, even with invalid q.
	now := time.Now().UTC()
	expiredToken, _ := createNotesReadTestSession(t, ctx, db, owner.ID, now.Add(-time.Minute))
	unknownToken, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("generate unknown token: %v", err)
	}
	invalidQTargets := []string{
		"/api/v1/notes?" + url.Values{"q": {strings.Repeat("a", 101)}}.Encode(),
		"/api/v1/notes?q=%FF",
	}
	authCases := []struct {
		name          string
		token         string
		includeCookie bool
	}{
		{name: "missing cookie", includeCookie: false},
		{name: "unknown token", token: unknownToken, includeCookie: true},
		{name: "expired session", token: expiredToken, includeCookie: true},
	}
	for _, authCase := range authCases {
		for _, target := range invalidQTargets {
			t.Run(authCase.name+" "+target, func(t *testing.T) {
				rec := performNotesReadRequest(router, target, authCase.token, authCase.includeCookie)
				if rec.Code != http.StatusUnauthorized {
					t.Fatalf("status = %d, want 401; body=%s", rec.Code, rec.Body.String())
				}
				headerID := assertNotesReadSuccessHeaders(t, rec)
				envelope := decodeRegisterJSON(t, rec.Body.Bytes())
				if len(envelope) != 1 {
					t.Fatalf("401 envelope keys = %v, want only error", envelope)
				}
				errorObject, ok := envelope["error"].(map[string]any)
				if !ok || len(errorObject) != 3 {
					t.Fatalf("401 error = %#v, want code, message, requestId", envelope["error"])
				}
				if errorObject["code"] != httpapi.CodeUnauthorized || errorObject["message"] != httpapi.MessageUnauthorized {
					t.Fatalf("401 error = %#v", errorObject)
				}
				if errorObject["requestId"] != headerID {
					t.Fatalf("error.requestId = %v, want %q", errorObject["requestId"], headerID)
				}
				if _, hasDetails := errorObject["details"]; hasDetails {
					t.Fatalf("401 must not include details: %s", rec.Body.String())
				}
			})
		}
	}
}
