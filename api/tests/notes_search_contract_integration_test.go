package tests

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"peo.local/app/internal/apierror"
	"peo.local/app/internal/auth"
	"peo.local/app/internal/auth/session"
	"peo.local/app/internal/httpapi"
	"peo.local/app/internal/notes"
)

// notesSearchContractError is the decoded error envelope shape shared by every
// note endpoint error response. Normalized contains the error object without
// requestId so responses can be compared for contract consistency.
type notesSearchContractError struct {
	status       int
	code         string
	message      string
	detailFields []string
	normalized   string
}

func notesSearchContractAssertErrorEnvelope(
	t *testing.T,
	resp *integrationResponse,
	wantStatus int,
	forbidden ...string,
) notesSearchContractError {
	t.Helper()
	if resp == nil {
		t.Fatal("respons nil")
	}
	if resp.StatusCode != wantStatus {
		t.Fatalf("status = %d, want %d; body=%s", resp.StatusCode, wantStatus, string(resp.Body))
	}
	if got := resp.Header.Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	if got := resp.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	if got := resp.Header.Values("Set-Cookie"); len(got) != 0 {
		t.Fatalf("Set-Cookie = %v, want none on error", got)
	}
	requestID := resp.Header.Get(httpapi.RequestIDHeader)
	if len(requestID) != 32 {
		t.Fatalf("X-Request-ID = %q, want 32 chars", requestID)
	}

	body := string(resp.Body)
	lowerBody := strings.ToLower(body)
	for _, marker := range []string{
		"<html", "<!doctype", "<body", "goroutine", "stack trace", "sqlstate",
		"select ", "insert ", "update ", "delete ", " from ", "/workspace", "api/internal",
	} {
		if strings.Contains(lowerBody, marker) {
			t.Fatalf("error body leaked internal marker %q: %s", marker, body)
		}
	}
	assertNoInternalLeak(t, body, forbidden...)

	envelope := decodeRegisterJSON(t, resp.Body)
	if len(envelope) != 1 {
		t.Fatalf("error envelope keys = %v, want only error; body=%s", envelope, body)
	}
	if _, hasData := envelope["data"]; hasData {
		t.Fatalf("error envelope must not contain data: %s", body)
	}
	if _, hasMeta := envelope["meta"]; hasMeta {
		t.Fatalf("error envelope must not contain meta: %s", body)
	}
	rawError, exists := envelope["error"]
	if !exists {
		t.Fatalf("error envelope missing error property: %s", body)
	}
	errorObject, ok := rawError.(map[string]any)
	if !ok {
		t.Fatalf("error = %#v, want JSON object", rawError)
	}
	for key := range errorObject {
		switch key {
		case "code", "message", "requestId", "details":
		default:
			t.Fatalf("error has unexpected property %q: %s", key, body)
		}
	}
	code, codeOK := errorObject["code"].(string)
	if !codeOK || strings.TrimSpace(code) == "" {
		t.Fatalf("error.code = %#v, want non-empty string", errorObject["code"])
	}
	message, messageOK := errorObject["message"].(string)
	if !messageOK || strings.TrimSpace(message) == "" {
		t.Fatalf("error.message = %#v, want non-empty string", errorObject["message"])
	}
	if errorObject["requestId"] != requestID {
		t.Fatalf("error.requestId = %v, want header requestId %q", errorObject["requestId"], requestID)
	}

	var detailFields []string
	rawDetails, hasDetails := errorObject["details"]
	if wantStatus == http.StatusBadRequest {
		if !hasDetails {
			t.Fatalf("400 error must include details: %s", body)
		}
		details, ok := rawDetails.(map[string]any)
		if !ok || len(details) == 0 {
			t.Fatalf("400 details = %#v, want non-empty object", rawDetails)
		}
		for field, rawMessage := range details {
			message, ok := rawMessage.(string)
			if !ok || strings.TrimSpace(field) == "" || strings.TrimSpace(message) == "" {
				t.Fatalf("400 detail = (%q, %#v), want non-empty field and string message", field, rawMessage)
			}
			detailFields = append(detailFields, field)
		}
	} else if hasDetails {
		t.Fatalf("%d error must not include details: %s", wantStatus, body)
	}

	normalizedBytes, err := json.Marshal(map[string]any{
		"code":    code,
		"message": message,
	})
	if err != nil {
		t.Fatalf("marshal normalized error: %v", err)
	}
	return notesSearchContractError{
		status:       resp.StatusCode,
		code:         code,
		message:      message,
		detailFields: detailFields,
		normalized:   string(normalizedBytes),
	}
}

func notesSearchContractAssertValidationError(
	t *testing.T,
	resp *integrationResponse,
	wantField string,
	forbidden ...string,
) notesSearchContractError {
	t.Helper()
	info := notesSearchContractAssertErrorEnvelope(t, resp, http.StatusBadRequest, forbidden...)
	if info.code != apierror.CodeValidationError {
		t.Fatalf("400 error.code = %q, want %q", info.code, apierror.CodeValidationError)
	}
	if info.message != apierror.MessageValidationError {
		t.Fatalf("400 error.message = %q, want %q", info.message, apierror.MessageValidationError)
	}
	if wantField != "" {
		found := false
		for _, field := range info.detailFields {
			if field == wantField {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("400 detail fields = %v, want field %q", info.detailFields, wantField)
		}
	}
	return info
}

func notesSearchContractAssertUnauthorized(t *testing.T, resp *integrationResponse, forbidden ...string) notesSearchContractError {
	t.Helper()
	info := notesSearchContractAssertErrorEnvelope(t, resp, http.StatusUnauthorized, forbidden...)
	if info.code != apierror.CodeUnauthenticated {
		t.Fatalf("401 error.code = %q, want %q", info.code, apierror.CodeUnauthenticated)
	}
	if info.message != apierror.MessageUnauthenticated {
		t.Fatalf("401 error.message = %q, want %q", info.message, apierror.MessageUnauthenticated)
	}
	return info
}

func notesSearchContractAssertNotFound(t *testing.T, resp *integrationResponse, forbidden ...string) notesSearchContractError {
	t.Helper()
	info := notesSearchContractAssertErrorEnvelope(t, resp, http.StatusNotFound, forbidden...)
	if info.code != apierror.CodeNotFound {
		t.Fatalf("404 error.code = %q, want %q", info.code, apierror.CodeNotFound)
	}
	if info.message != apierror.MessageNotFound {
		t.Fatalf("404 error.message = %q, want %q", info.message, apierror.MessageNotFound)
	}
	return info
}

func notesSearchContractCreateNote(
	t *testing.T,
	user *integrationUser,
	title, content string,
) integrationNote {
	t.Helper()
	resp := user.Client.DoJSON(t, http.MethodPost, "/api/v1/notes", map[string]string{
		"title":   title,
		"content": content,
	})
	data, _ := notesContractAssertSuccess(t, resp, http.StatusCreated)
	dataObject, ok := data.(map[string]any)
	if !ok {
		t.Fatalf("created note data = %#v, want object", data)
	}
	note := integrationNoteFromJSON(t, dataObject)
	if note.UserID != user.ID || note.UserIDString != user.IDString {
		t.Fatalf("created note user_id = %q, want %q", note.UserIDString, user.IDString)
	}
	if note.Title != strings.TrimSpace(title) || note.Content != content {
		t.Fatalf("created note = %+v, want trimmed title %q and verbatim content %q", note, strings.TrimSpace(title), content)
	}
	return note
}

func notesSearchContractSearch(
	t *testing.T,
	client *integrationClient,
	q string,
	forbidden ...string,
) []notesReadNoteJSON {
	t.Helper()
	target := "/api/v1/notes?" + url.Values{"q": {q}}.Encode()
	resp := client.Do(t, http.MethodGet, target, "")
	data, _ := notesContractAssertSuccess(t, resp, http.StatusOK)
	assertNoInternalLeak(t, string(resp.Body), forbidden...)
	return notesContractDecodeList(t, data)
}

func notesSearchContractAssertOnlyNotes(
	t *testing.T,
	list []notesReadNoteJSON,
	user *integrationUser,
	want ...integrationNote,
) {
	t.Helper()
	wantIDs := make([]int64, len(want))
	wantSet := make(map[string]struct{}, len(want))
	for i, note := range want {
		wantIDs[i] = note.ID
		wantSet[note.IDString] = struct{}{}
	}
	notesSearchAssertIDs(t, list, wantIDs...)
	for _, item := range list {
		if item.UserID != user.IDString {
			t.Fatalf("search item user_id = %q, want %q: %+v", item.UserID, user.IDString, item)
		}
		if _, ok := wantSet[item.ID]; !ok {
			t.Fatalf("search returned unexpected note: %+v", item)
		}
	}
}

func notesSearchContractCountUserNotes(t *testing.T, h *integrationHarness, userID int64) int {
	t.Helper()
	var count int
	if err := h.DB.QueryRowContext(
		h.Ctx,
		`SELECT count(*) FROM notes WHERE user_id = $1`,
		userID,
	).Scan(&count); err != nil {
		t.Fatalf("count notes for user %d: %v", userID, err)
	}
	return count
}

func notesSearchContractClientWithCookie(
	t *testing.T,
	h *integrationHarness,
	label, cookieName, cookieValue string,
) *integrationClient {
	t.Helper()
	client, err := newIntegrationClient(h.BaseURL, label)
	if err != nil {
		t.Fatalf("buat klien %s: %v", label, err)
	}
	t.Cleanup(client.close)
	client.httpClient.Jar.SetCookies(client.base, []*http.Cookie{{
		Name:  cookieName,
		Value: cookieValue,
		Path:  "/",
	}})
	return client
}

func TestNotesSearchContractIsolationHarnessIntegration(t *testing.T) {
	h := newIntegrationHarness(t)
	noteABefore := loadStoredNote(t, h.Ctx, h.DB, h.NoteA.ID)
	noteBBefore := loadStoredNote(t, h.Ctx, h.DB, h.NoteB.ID)

	sharedToken := "sharedsearch-" + h.RunID
	tokenA := "uniaquea-" + h.RunID
	tokenB := "uniqb-" + h.RunID

	aShared := notesSearchContractCreateNote(
		t,
		h.UserA,
		"Shared A "+sharedToken,
		"alpha only A "+tokenA,
	)
	aTitleOnly := notesSearchContractCreateNote(
		t,
		h.UserA,
		"Case Title "+tokenA,
		"plain body without shared marker",
	)
	bShared := notesSearchContractCreateNote(
		t,
		h.UserB,
		"Shared B "+sharedToken,
		"beta only B "+tokenB,
	)
	bTitleOnly := notesSearchContractCreateNote(
		t,
		h.UserB,
		"B Only "+tokenB,
		"beta plain body only",
	)

	forbiddenA := []string{
		aShared.Title, aShared.Content, aTitleOnly.Title, aTitleOnly.Content,
		tokenA, h.UserA.Email,
	}
	forbiddenB := []string{
		bShared.Title, bShared.Content, bTitleOnly.Title, bTitleOnly.Content,
		tokenB, h.UserB.Email,
	}

	// The same q string from A and B returns only the caller's matching note.
	listA := notesSearchContractSearch(t, h.UserA.Client, sharedToken, forbiddenB...)
	notesSearchContractAssertOnlyNotes(t, listA, h.UserA, aShared)

	listB := notesSearchContractSearch(t, h.UserB.Client, sharedToken, forbiddenA...)
	notesSearchContractAssertOnlyNotes(t, listB, h.UserB, bShared)

	// A's unique token never appears through B's search or normal list, and
	// B's unique token never appears through A's search.
	leakedA := notesSearchContractSearch(t, h.UserB.Client, tokenA, forbiddenA...)
	if len(leakedA) != 0 {
		t.Fatalf("user B search by user A token leaked notes: %+v", leakedA)
	}
	leakedB := notesSearchContractSearch(t, h.UserA.Client, tokenB, forbiddenB...)
	if len(leakedB) != 0 {
		t.Fatalf("user A search by user B token leaked notes: %+v", leakedB)
	}

	listRespB := h.UserB.Client.Do(t, http.MethodGet, "/api/v1/notes", "")
	listDataB, _ := notesContractAssertSuccess(t, listRespB, http.StatusOK)
	listBAll := notesContractDecodeList(t, listDataB)
	assertNoInternalLeak(t, string(listRespB.Body), forbiddenA...)
	notesSearchContractAssertOnlyNotes(t, listBAll, h.UserB, h.NoteB, bShared, bTitleOnly)

	// Searching by pieces of A's title/content from B also returns no foreign
	// derivative data.
	for _, q := range []string{tokenA, "Case Title", "plain body without shared marker"} {
		leaked := notesSearchContractSearch(t, h.UserB.Client, q, forbiddenA...)
		if len(leaked) != 0 {
			t.Fatalf("user B search q=%q leaked user A notes: %+v", q, leaked)
		}
	}
	// Sanity check: A can still find its own notes by the same fragments.
	notesSearchContractAssertOnlyNotes(
		t,
		notesSearchContractSearch(t, h.UserA.Client, tokenA, forbiddenB...),
		h.UserA,
		aTitleOnly,
		aShared,
	)

	notesContractAssertStoredUnchanged(t, h, noteABefore)
	notesContractAssertStoredUnchanged(t, h, noteBBefore)
}

func TestNotesSearchContractSemanticsHarnessIntegration(t *testing.T) {
	h := newIntegrationHarness(t)
	noteABefore := loadStoredNote(t, h.Ctx, h.DB, h.NoteA.ID)
	countBeforeA := notesSearchContractCountUserNotes(t, h, h.UserA.ID)

	runMarker := strings.ReplaceAll(h.RunID, "-", "")
	titleMarker := "TitleCase" + runMarker
	contentMarker := "ContentCase" + runMarker

	titleNote := notesSearchContractCreateNote(
		t,
		h.UserA,
		"MiXeD "+titleMarker+" WORD",
		"unrelated content "+runMarker,
	)
	contentNote := notesSearchContractCreateNote(
		t,
		h.UserA,
		"other title "+runMarker,
		"BoDy "+contentMarker+" END",
	)
	percentNote := notesSearchContractCreateNote(
		t,
		h.UserA,
		"Diskon 50% "+runMarker,
		"promo",
	)
	_ = notesSearchContractCreateNote(
		t,
		h.UserA,
		"Diskon 500 "+runMarker,
		"promo",
	)
	underscoreNote := notesSearchContractCreateNote(
		t,
		h.UserA,
		"nama_file.txt "+runMarker,
		"isi",
	)
	_ = notesSearchContractCreateNote(
		t,
		h.UserA,
		"namafile.txt "+runMarker,
		"isi",
	)

	// Case-insensitive matching works for both title and content using both
	// lower-case and upper-case query variants.
	for _, tc := range []struct {
		name  string
		query string
		note  integrationNote
	}{
		{name: "title lower query", query: strings.ToLower(titleMarker), note: titleNote},
		{name: "title upper query", query: strings.ToUpper(titleMarker), note: titleNote},
		{name: "content lower query", query: strings.ToLower(contentMarker), note: contentNote},
		{name: "content upper query", query: strings.ToUpper(contentMarker), note: contentNote},
	} {
		t.Run(tc.name, func(t *testing.T) {
			list := notesSearchContractSearch(t, h.UserA.Client, tc.query)
			notesSearchContractAssertOnlyNotes(t, list, h.UserA, tc.note)
		})
	}

	// Surrounding Unicode whitespace is trimmed before matching and before the
	// clean, empty q path is selected.
	for _, tc := range []struct {
		name  string
		query string
		note  integrationNote
	}{
		{name: "ascii trim", query: "  \t" + strings.ToLower(titleMarker) + "\n  ", note: titleNote},
		{name: "unicode trim", query: "\u00a0" + strings.ToUpper(contentMarker) + "\u2003", note: contentNote},
	} {
		t.Run(tc.name, func(t *testing.T) {
			list := notesSearchContractSearch(t, h.UserA.Client, tc.query)
			notesSearchContractAssertOnlyNotes(t, list, h.UserA, tc.note)
		})
	}

	// % and _ are literal characters, not SQL LIKE wildcards that match every
	// note.
	notesSearchContractAssertOnlyNotes(
		t,
		notesSearchContractSearch(t, h.UserA.Client, "%"),
		h.UserA,
		percentNote,
	)
	notesSearchContractAssertOnlyNotes(
		t,
		notesSearchContractSearch(t, h.UserA.Client, "50%"),
		h.UserA,
		percentNote,
	)
	notesSearchContractAssertOnlyNotes(
		t,
		notesSearchContractSearch(t, h.UserA.Client, "_"),
		h.UserA,
		underscoreNote,
	)

	// Exactly 100 code points after trimming is accepted, including when
	// surrounding whitespace makes the raw query longer than 100 characters.
	// Use a character that does not appear in other fixture notes so only the
	// boundary note matches.
	exact100 := strings.Repeat("z", 100)
	hundredNote := notesSearchContractCreateNote(
		t,
		h.UserA,
		exact100,
		"hundred boundary",
	)
	for _, tc := range []struct {
		name  string
		query string
	}{
		{name: "exact 100", query: exact100},
		{name: "exact 100 with two leading and trailing spaces", query: "  " + exact100 + "  "},
		{name: "exact 100 with mixed unicode whitespace", query: "\u00a0\t" + exact100 + "\u2003  "},
	} {
		t.Run(tc.name, func(t *testing.T) {
			list := notesSearchContractSearch(t, h.UserA.Client, tc.query)
			notesSearchContractAssertOnlyNotes(t, list, h.UserA, hundredNote)
		})
	}

	// A padded 100-code-point multibyte query has more than 100 raw runes and
	// bytes but remains valid because the limit is checked after trimming.
	paddedMultibyte100 := "  " + strings.Repeat("é", 100) + "  "
	if list := notesSearchContractSearch(t, h.UserA.Client, paddedMultibyte100); len(list) != 0 {
		t.Fatalf("padded multibyte 100 search matched unexpected notes: %+v", list)
	}

	// More than 100 code points after trimming is rejected with the 400 error
	// envelope and does not mutate data.
	for _, tc := range []struct {
		name  string
		query string
	}{
		{name: "101 ascii", query: strings.Repeat("z", 101)},
		{name: "101 after trim", query: "  " + strings.Repeat("z", 101) + "  "},
		{name: "101 multibyte", query: strings.Repeat("é", 101)},
		{name: "101 multibyte after trim", query: "  " + strings.Repeat("é", 101) + "  "},
	} {
		t.Run(tc.name, func(t *testing.T) {
			resp := h.UserA.Client.Do(
				t,
				http.MethodGet,
				"/api/v1/notes?"+url.Values{"q": {tc.query}}.Encode(),
				"",
			)
			forbidden := []string{tc.query, strings.TrimSpace(tc.query), titleNote.Title, contentNote.Title}
			notesSearchContractAssertValidationError(t, resp, notes.FieldQuery, forbidden...)
		})
	}

	// Every created note still exists with its original data and count.
	if got := notesSearchContractCountUserNotes(t, h, h.UserA.ID); got != countBeforeA+7 {
		t.Fatalf("owner note count after search tests = %d, want %d", got, countBeforeA+7)
	}
	notesContractAssertStoredUnchanged(t, h, noteABefore)
	for _, note := range []integrationNote{
		titleNote, contentNote, percentNote, underscoreNote, hundredNote,
	} {
		after := loadStoredNote(t, h.Ctx, h.DB, note.ID)
		if after.userID != h.UserA.ID || after.title != note.Title || after.content != note.Content {
			t.Fatalf("search test note %d changed: before=%+v after=%+v", note.ID, note, after)
		}
	}
}

func TestNotesAuthContractAllNoteEndpoints401HarnessIntegration(t *testing.T) {
	h := newIntegrationHarness(t)
	noteABefore := loadStoredNote(t, h.Ctx, h.DB, h.NoteA.ID)
	noteBBefore := loadStoredNote(t, h.Ctx, h.DB, h.NoteB.ID)
	countABefore := notesSearchContractCountUserNotes(t, h, h.UserA.ID)
	countBBefore := notesSearchContractCountUserNotes(t, h, h.UserB.ID)

	cookieA := h.UserA.Client.Cookie(t, auth.SessionCookieName)
	if cookieA == nil || cookieA.Value == "" {
		t.Fatal("user A has no session cookie")
	}
	unknownToken, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("generate unknown token: %v", err)
	}
	invalidClients := []struct {
		name   string
		client *integrationClient
	}{
		{name: "no cookie", client: h.Anonymous},
		{name: "unknown token", client: notesSearchContractClientWithCookie(t, h, "unknown", auth.SessionCookieName, unknownToken)},
		{name: "tampered token", client: notesSearchContractClientWithCookie(t, h, "tampered", auth.SessionCookieName, cookieA.Value+"tampered")},
		{name: "wrong cookie name", client: notesSearchContractClientWithCookie(t, h, "wrong-name", "other", cookieA.Value)},
	}

	attackTitle := fmt.Sprintf("[%s] unauthorized create title", h.RunID)
	attackContent := fmt.Sprintf("[%s] unauthorized content", h.RunID)
	updateBody := fmt.Sprintf(`{"title":%q,"content":%q}`, attackTitle, attackContent)
	createBody := updateBody
	noteATarget := "/api/v1/notes/" + h.NoteA.IDString
	noteBTarget := "/api/v1/notes/" + h.NoteB.IDString
	requests := []struct {
		name   string
		method string
		target string
		body   string
	}{
		{name: "list", method: http.MethodGet, target: "/api/v1/notes"},
		{name: "search valid q", method: http.MethodGet, target: "/api/v1/notes?" + url.Values{"q": {h.NoteA.Title}}.Encode()},
		{name: "search invalid q", method: http.MethodGet, target: "/api/v1/notes?" + url.Values{"q": {strings.Repeat("x", 101)}}.Encode()},
		{name: "create valid body", method: http.MethodPost, target: "/api/v1/notes", body: createBody},
		{name: "create malformed body", method: http.MethodPost, target: "/api/v1/notes", body: `{`},
		{name: "detail own-looking note", method: http.MethodGet, target: noteATarget},
		{name: "detail other note", method: http.MethodGet, target: noteBTarget},
		{name: "update valid body", method: http.MethodPut, target: noteATarget, body: updateBody},
		{name: "update malformed body", method: http.MethodPut, target: noteATarget, body: `{`},
		{name: "delete", method: http.MethodDelete, target: noteATarget},
	}

	forbiddenBase := []string{
		h.NoteA.Title, h.NoteA.Content, h.NoteB.Title, h.NoteB.Content,
		attackTitle, attackContent, h.UserA.Email, h.UserB.Email,
		cookieA.Value, unknownToken, cookieA.Value + "tampered",
	}
	var baseline string
	for _, invalid := range invalidClients {
		for _, req := range requests {
			t.Run(invalid.name+" "+req.name, func(t *testing.T) {
				resp := invalid.client.Do(t, req.method, req.target, req.body)
				info := notesSearchContractAssertUnauthorized(t, resp, forbiddenBase...)
				if baseline == "" {
					baseline = info.normalized
				} else if info.normalized != baseline {
					t.Fatalf("401 error differs: got %s, want %s", info.normalized, baseline)
				}
			})
		}
	}

	if got := notesSearchContractCountUserNotes(t, h, h.UserA.ID); got != countABefore {
		t.Fatalf("user A note count after unauthorized requests = %d, want %d", got, countABefore)
	}
	if got := notesSearchContractCountUserNotes(t, h, h.UserB.ID); got != countBBefore {
		t.Fatalf("user B note count after unauthorized requests = %d, want %d", got, countBBefore)
	}
	var attackRows int
	if err := h.DB.QueryRowContext(
		h.Ctx,
		`SELECT count(*) FROM notes WHERE title = $1 OR content = $2`,
		attackTitle,
		attackContent,
	).Scan(&attackRows); err != nil {
		t.Fatalf("count unauthorized attack rows: %v", err)
	}
	if attackRows != 0 {
		t.Fatalf("notes created by unauthorized requests = %d, want 0", attackRows)
	}
	notesContractAssertStoredUnchanged(t, h, noteABefore)
	notesContractAssertStoredUnchanged(t, h, noteBBefore)
}

func TestNotesValidationContract400HarnessIntegration(t *testing.T) {
	h := newIntegrationHarness(t)
	noteABefore := loadStoredNote(t, h.Ctx, h.DB, h.NoteA.ID)
	noteBBefore := loadStoredNote(t, h.Ctx, h.DB, h.NoteB.ID)
	countABefore := notesSearchContractCountUserNotes(t, h, h.UserA.ID)
	countBBefore := notesSearchContractCountUserNotes(t, h, h.UserB.ID)

	// Content may be empty per the OpenAPI contract; malformed JSON, empty
	// bodies, missing fields, blank titles, nulls, wrong types, and trailing
	// data are rejected. None of the invalid inputs may create or modify data.
	invalidBodies := []struct {
		name      string
		body      string
		wantField string
		forbidden []string
	}{
		{name: "malformed json", body: `{"title":"RAHASIA","content":`, wantField: notes.FieldBody, forbidden: []string{"RAHASIA"}},
		{name: "empty body", body: ``, wantField: apierror.FieldContentType},
		{name: "trailing data", body: `{"title":"RAHASIA","content":"x"} {"extra":1}`, wantField: notes.FieldBody, forbidden: []string{"RAHASIA"}},
		{name: "array body", body: `[{"title":"RAHASIA","content":"x"}]`, wantField: notes.FieldBody, forbidden: []string{"RAHASIA"}},
		{name: "null body", body: `null`, wantField: notes.FieldBody},
		{name: "missing title", body: `{"content":"RAHASIA"}`, wantField: notes.FieldTitle, forbidden: []string{"RAHASIA"}},
		{name: "empty title", body: `{"title":"","content":"RAHASIA"}`, wantField: notes.FieldTitle, forbidden: []string{"RAHASIA"}},
		{name: "whitespace title", body: `{"title":"   ","content":"RAHASIA"}`, wantField: notes.FieldTitle, forbidden: []string{"RAHASIA"}},
		{name: "null title", body: `{"title":null,"content":"RAHASIA"}`, wantField: notes.FieldTitle, forbidden: []string{"RAHASIA"}},
		{name: "wrong title type", body: `{"title":123,"content":"RAHASIA"}`, wantField: notes.FieldTitle, forbidden: []string{"RAHASIA"}},
		{name: "missing content", body: `{"title":"RAHASIA"}`, wantField: notes.FieldContent, forbidden: []string{"RAHASIA"}},
		{name: "null content", body: `{"title":"RAHASIA","content":null}`, wantField: notes.FieldContent, forbidden: []string{"RAHASIA"}},
		{name: "wrong content type", body: `{"title":"RAHASIA","content":{"x":1}}`, wantField: notes.FieldContent, forbidden: []string{"RAHASIA"}},
		{name: "array content type", body: `{"title":"RAHASIA","content":[1,2]}`, wantField: notes.FieldContent, forbidden: []string{"RAHASIA"}},
	}
	baselineForbidden := append([]string{h.NoteA.Title, h.NoteA.Content, h.NoteB.Title, h.NoteB.Content}, h.UserA.Email, h.UserB.Email)

	for _, tc := range invalidBodies {
		t.Run("create "+tc.name, func(t *testing.T) {
			resp := h.UserA.Client.Do(t, http.MethodPost, "/api/v1/notes", tc.body)
			forbidden := append(append([]string{}, baselineForbidden...), tc.forbidden...)
			notesSearchContractAssertValidationError(t, resp, tc.wantField, forbidden...)
			if got := notesSearchContractCountUserNotes(t, h, h.UserA.ID); got != countABefore {
				t.Fatalf("user A note count after invalid create = %d, want %d", got, countABefore)
			}
			notesContractAssertStoredUnchanged(t, h, noteABefore)
			notesContractAssertStoredUnchanged(t, h, noteBBefore)
		})
	}

	noteATarget := "/api/v1/notes/" + h.NoteA.IDString
	for _, tc := range invalidBodies {
		t.Run("update "+tc.name, func(t *testing.T) {
			resp := h.UserA.Client.Do(t, http.MethodPut, noteATarget, tc.body)
			forbidden := append(append([]string{}, baselineForbidden...), tc.forbidden...)
			notesSearchContractAssertValidationError(t, resp, tc.wantField, forbidden...)
			if got := notesSearchContractCountUserNotes(t, h, h.UserA.ID); got != countABefore {
				t.Fatalf("user A note count after invalid update = %d, want %d", got, countABefore)
			}
			notesContractAssertStoredUnchanged(t, h, noteABefore)
			notesContractAssertStoredUnchanged(t, h, noteBBefore)
		})
	}

	// The path id format is validated first, so an invalid id returns 400 with
	// details.id even when the payload is also invalid.
	t.Run("update invalid id with invalid payload", func(t *testing.T) {
		resp := h.UserA.Client.Do(t, http.MethodPut, "/api/v1/notes/not-an-id", `{"title":" ","content":"RAHASIA"}`)
		notesSearchContractAssertValidationError(t, resp, notes.FieldID, append(baselineForbidden, "RAHASIA")...)
		notesContractAssertStoredUnchanged(t, h, noteABefore)
		notesContractAssertStoredUnchanged(t, h, noteBBefore)
	})

	// Search q > 100 is a validation error with field q and no data changes.
	for _, tc := range []struct {
		name  string
		query string
	}{
		{name: "search q 101", query: strings.Repeat("x", 101)},
		{name: "search q 101 after trim", query: "  " + strings.Repeat("x", 101) + "  "},
	} {
		t.Run(tc.name, func(t *testing.T) {
			resp := h.UserA.Client.Do(
				t,
				http.MethodGet,
				"/api/v1/notes?"+url.Values{"q": {tc.query}}.Encode(),
				"",
			)
			notesSearchContractAssertValidationError(
				t,
				resp,
				notes.FieldQuery,
				append(baselineForbidden, tc.query, strings.TrimSpace(tc.query))...,
			)
			if got := notesSearchContractCountUserNotes(t, h, h.UserA.ID); got != countABefore {
				t.Fatalf("user A note count after invalid search = %d, want %d", got, countABefore)
			}
			notesContractAssertStoredUnchanged(t, h, noteABefore)
			notesContractAssertStoredUnchanged(t, h, noteBBefore)
		})
	}

	if got := notesSearchContractCountUserNotes(t, h, h.UserA.ID); got != countABefore {
		t.Fatalf("user A note count after validation tests = %d, want %d", got, countABefore)
	}
	if got := notesSearchContractCountUserNotes(t, h, h.UserB.ID); got != countBBefore {
		t.Fatalf("user B note count after validation tests = %d, want %d", got, countBBefore)
	}
}

func TestNotesErrorEnvelopeConsistencyHarnessIntegration(t *testing.T) {
	h := newIntegrationHarness(t)
	noteABefore := loadStoredNote(t, h.Ctx, h.DB, h.NoteA.ID)
	noteBBefore := loadStoredNote(t, h.Ctx, h.DB, h.NoteB.ID)
	countABefore := notesSearchContractCountUserNotes(t, h, h.UserA.ID)
	countBBefore := notesSearchContractCountUserNotes(t, h, h.UserB.ID)

	unknownToken, err := session.GenerateToken()
	if err != nil {
		t.Fatalf("generate unknown token: %v", err)
	}
	unknownClient := notesSearchContractClientWithCookie(t, h, "unknown", auth.SessionCookieName, unknownToken)

	missingID := notesContractMissingNoteID(t, h)
	missingTarget := "/api/v1/notes/" + strconv.FormatInt(missingID, 10)
	noteATarget := "/api/v1/notes/" + h.NoteA.IDString
	attackTitle := fmt.Sprintf("[%s] envelope title", h.RunID)
	attackContent := fmt.Sprintf("[%s] envelope content", h.RunID)

	// 400 responses from create, update, and search all use the validation
	// error envelope shape with field details and without success fields.
	validationCases := []struct {
		name      string
		client    *integrationClient
		method    string
		target    string
		body      string
		wantField string
	}{
		{name: "create malformed json", client: h.UserA.Client, method: http.MethodPost, target: "/api/v1/notes", body: `{"title":`, wantField: notes.FieldBody},
		{name: "create missing title", client: h.UserA.Client, method: http.MethodPost, target: "/api/v1/notes", body: `{"content":"x"}`, wantField: notes.FieldTitle},
		{name: "update empty title", client: h.UserA.Client, method: http.MethodPut, target: noteATarget, body: `{"title":" ","content":"x"}`, wantField: notes.FieldTitle},
		{name: "update wrong content type", client: h.UserA.Client, method: http.MethodPut, target: noteATarget, body: `{"title":"x","content":7}`, wantField: notes.FieldContent},
		{name: "search q too long", client: h.UserA.Client, method: http.MethodGet, target: "/api/v1/notes?" + url.Values{"q": {strings.Repeat("q", 101)}}.Encode(), wantField: notes.FieldQuery},
		{name: "invalid id get", client: h.UserA.Client, method: http.MethodGet, target: "/api/v1/notes/not-an-id", wantField: notes.FieldID},
		{name: "invalid id put", client: h.UserA.Client, method: http.MethodPut, target: "/api/v1/notes/not-an-id", body: `{"title":"x","content":"y"}`, wantField: notes.FieldID},
		{name: "invalid id delete", client: h.UserA.Client, method: http.MethodDelete, target: "/api/v1/notes/not-an-id", wantField: notes.FieldID},
	}
	var validationNormalized string
	for _, tc := range validationCases {
		t.Run("400 "+tc.name, func(t *testing.T) {
			resp := tc.client.Do(t, tc.method, tc.target, tc.body)
			info := notesSearchContractAssertValidationError(
				t,
				resp,
				tc.wantField,
				h.NoteA.Title, h.NoteA.Content, h.NoteB.Title, h.NoteB.Content,
				h.UserA.Email, h.UserB.Email,
			)
			if validationNormalized == "" {
				validationNormalized = info.normalized
			} else if info.normalized != validationNormalized {
				t.Fatalf("400 outer error differs: got %s, want %s", info.normalized, validationNormalized)
			}
		})
	}

	// 401 responses for missing and unknown sessions all use the same error
	// envelope shape without success fields or details.
	unauthorizedCases := []struct {
		name   string
		client *integrationClient
		method string
		target string
		body   string
	}{
		{name: "anonymous list", client: h.Anonymous, method: http.MethodGet, target: "/api/v1/notes"},
		{name: "anonymous create", client: h.Anonymous, method: http.MethodPost, target: "/api/v1/notes", body: `{"title":"x","content":"y"}`},
		{name: "unknown detail", client: unknownClient, method: http.MethodGet, target: noteATarget},
		{name: "unknown search", client: unknownClient, method: http.MethodGet, target: "/api/v1/notes?q=x"},
	}
	var unauthorizedNormalized string
	for _, tc := range unauthorizedCases {
		t.Run("401 "+tc.name, func(t *testing.T) {
			resp := tc.client.Do(t, tc.method, tc.target, tc.body)
			info := notesSearchContractAssertUnauthorized(
				t,
				resp,
				h.NoteA.Title, h.NoteA.Content, h.NoteB.Title, h.NoteB.Content,
				h.UserA.Email, h.UserB.Email, unknownToken,
			)
			if unauthorizedNormalized == "" {
				unauthorizedNormalized = info.normalized
			} else if info.normalized != unauthorizedNormalized {
				t.Fatalf("401 error differs: got %s, want %s", info.normalized, unauthorizedNormalized)
			}
		})
	}

	// 404 responses for missing, foreign-owned, and invalid note ids all use
	// the same opaque error envelope shape without success fields or details.
	forbidden404 := []string{
		h.NoteA.Title, h.NoteA.Content, h.NoteB.Title, h.NoteB.Content,
		attackTitle, attackContent, h.UserA.Email, h.UserB.Email,
	}
	notFoundCases := []struct {
		name   string
		client *integrationClient
		method string
		target string
		body   string
	}{
		{name: "missing get", client: h.UserA.Client, method: http.MethodGet, target: missingTarget},
		{name: "missing put", client: h.UserA.Client, method: http.MethodPut, target: missingTarget, body: `{"title":"x","content":"y"}`},
		{name: "missing delete", client: h.UserA.Client, method: http.MethodDelete, target: missingTarget},
		{name: "foreign get", client: h.UserB.Client, method: http.MethodGet, target: noteATarget},
		{name: "foreign put", client: h.UserB.Client, method: http.MethodPut, target: noteATarget, body: `{"title":"` + attackTitle + `","content":"` + attackContent + `"}`},
		{name: "foreign delete", client: h.UserB.Client, method: http.MethodDelete, target: noteATarget},
		{name: "missing get as B", client: h.UserB.Client, method: http.MethodGet, target: missingTarget},
	}
	var notFoundNormalized string
	for _, tc := range notFoundCases {
		t.Run("404 "+tc.name, func(t *testing.T) {
			resp := tc.client.Do(t, tc.method, tc.target, tc.body)
			info := notesSearchContractAssertNotFound(t, resp, forbidden404...)
			if notFoundNormalized == "" {
				notFoundNormalized = info.normalized
			} else if info.normalized != notFoundNormalized {
				t.Fatalf("404 error differs: got %s, want %s", info.normalized, notFoundNormalized)
			}
		})
	}

	if got := notesSearchContractCountUserNotes(t, h, h.UserA.ID); got != countABefore {
		t.Fatalf("user A note count after error envelope tests = %d, want %d", got, countABefore)
	}
	if got := notesSearchContractCountUserNotes(t, h, h.UserB.ID); got != countBBefore {
		t.Fatalf("user B note count after error envelope tests = %d, want %d", got, countBBefore)
	}
	notesContractAssertStoredUnchanged(t, h, noteABefore)
	notesContractAssertStoredUnchanged(t, h, noteBBefore)
}
