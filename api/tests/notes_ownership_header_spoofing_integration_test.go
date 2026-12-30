package tests

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"
)

// notesOwnershipSpoofRequest performs a request through a real user's cookie
// jar while adding arbitrary client-controlled headers. It is used to prove
// that note ownership is derived only from the server-side session principal
// and cannot be overridden by identity headers.
func notesOwnershipSpoofRequest(
	t *testing.T,
	client *integrationClient,
	method, target string,
	payload any,
	headers map[string]string,
) *integrationResponse {
	t.Helper()
	var body io.Reader
	if payload != nil {
		encoded, err := json.Marshal(payload)
		if err != nil {
			t.Fatalf("marshal spoof payload %s %s: %v", method, target, err)
		}
		body = strings.NewReader(string(encoded))
	}
	req, err := http.NewRequest(method, client.baseURL+target, body)
	if err != nil {
		t.Fatalf("build spoof request %s %s: %v", method, target, err)
	}
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	resp, err := client.httpClient.Do(req)
	if err != nil {
		t.Fatalf("spoof request %s %s: %v", method, target, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read spoof response %s %s: %v", method, target, err)
	}
	return &integrationResponse{
		StatusCode: resp.StatusCode,
		Header:     resp.Header.Clone(),
		Body:       raw,
	}
}

// TestNotesOwnershipIgnoresSpoofedIdentityHeadersIntegration covers the gap
// left by body/query spoofing tests: a client cannot select another user as
// owner through HTTP headers such as X-User-ID or X-Session-ID on any note
// operation. Ownership must always come from the validated cookie session.
func TestNotesOwnershipIgnoresSpoofedIdentityHeadersIntegration(t *testing.T) {
	h := newIntegrationHarness(t)

	runToken := strings.ReplaceAll(h.RunID, "-", "")
	sharedMarker := "spoofshared" + randomSuffix(t)
	spoofHeaders := map[string]string{
		"X-User-ID":    h.UserB.IDString,
		"X-Session-ID": "1",
		"X-Owner-ID":   h.UserB.IDString,
	}

	// Creating a note as A while sending B's identity headers must still
	// persist A as the owner.
	titleA := "A spoof " + sharedMarker
	contentA := "A content " + runToken
	createResp := notesOwnershipSpoofRequest(
		t,
		h.UserA.Client,
		http.MethodPost,
		"/api/v1/notes",
		map[string]string{"title": titleA, "content": contentA},
		spoofHeaders,
	)
	createData, _ := notesContractAssertSuccess(t, createResp, http.StatusCreated)
	createdA := notesContractDecodeNote(t, createData)
	if createdA.UserID != h.UserA.IDString {
		t.Fatalf("created user_id = %q, want session owner %q", createdA.UserID, h.UserA.IDString)
	}
	if createdA.ID == h.NoteB.IDString || createdA.ID == h.NoteA.IDString {
		t.Fatalf("created id = %q, want server-generated id distinct from fixtures", createdA.ID)
	}
	createdAID, err := strconv.ParseInt(createdA.ID, 10, 64)
	if err != nil || createdAID <= 0 {
		t.Fatalf("created note id %q invalid: %v", createdA.ID, err)
	}
	if stored := loadStoredNote(t, h.Ctx, h.DB, createdAID); stored.userID != h.UserA.ID ||
		stored.title != titleA || stored.content != contentA {
		t.Fatalf("stored spoof-created note = %+v, want owner A %d", stored, h.UserA.ID)
	}

	// B creates a note sharing the search marker so A's list/search proves the
	// spoofed headers cannot switch the query scope to B.
	bTitle := "B secret " + sharedMarker
	bContent := "B secret content " + runToken
	bCreateResp := h.UserB.Client.DoJSON(t, http.MethodPost, "/api/v1/notes", map[string]string{
		"title":   bTitle,
		"content": bContent,
	})
	bCreateData, _ := notesContractAssertSuccess(t, bCreateResp, http.StatusCreated)
	bNote := notesContractDecodeNote(t, bCreateData)
	bNoteID, err := strconv.ParseInt(bNote.ID, 10, 64)
	if err != nil || bNoteID <= 0 {
		t.Fatalf("B note id %q invalid: %v", bNote.ID, err)
	}
	bNoteBefore := loadStoredNote(t, h.Ctx, h.DB, bNoteID)
	bCountBefore := idorCountUserNotes(t, h, h.UserB.ID)
	forbiddenB := []string{
		bTitle,
		bContent,
		h.UserB.Email,
		strconv.Quote(bNote.ID),
		strconv.Quote(h.UserB.IDString),
	}

	t.Run("list ignores spoofed identity headers", func(t *testing.T) {
		resp := notesOwnershipSpoofRequest(t, h.UserA.Client, http.MethodGet, "/api/v1/notes", nil, spoofHeaders)
		data, _ := notesContractAssertSuccess(t, resp, http.StatusOK)
		list := notesContractDecodeList(t, data)
		body := string(resp.Body)
		for _, forbidden := range forbiddenB {
			if strings.Contains(body, forbidden) {
				t.Fatalf("list with spoofed headers leaked %q: %s", forbidden, body)
			}
		}
		foundCreated := false
		for _, item := range list {
			if item.UserID != h.UserA.IDString {
				t.Fatalf("list item user_id = %q, want session owner %q: %+v", item.UserID, h.UserA.IDString, item)
			}
			if item.ID == bNote.ID || item.Title == bTitle || item.Content == bContent {
				t.Fatalf("list with spoofed headers leaked B note: %+v", item)
			}
			if item.ID == createdA.ID {
				foundCreated = true
			}
		}
		if !foundCreated {
			t.Fatalf("list with spoofed headers did not contain A's created note %q: %+v", createdA.ID, list)
		}
	})

	t.Run("search ignores spoofed identity headers", func(t *testing.T) {
		target := "/api/v1/notes?" + url.Values{"q": {sharedMarker}}.Encode()
		resp := notesOwnershipSpoofRequest(t, h.UserA.Client, http.MethodGet, target, nil, spoofHeaders)
		data, _ := notesContractAssertSuccess(t, resp, http.StatusOK)
		list := notesContractDecodeList(t, data)
		if len(list) != 1 || list[0].ID != createdA.ID || list[0].UserID != h.UserA.IDString {
			t.Fatalf("search with spoofed headers = %+v, want only A note %s", list, createdA.ID)
		}
		for _, forbidden := range forbiddenB {
			if strings.Contains(string(resp.Body), forbidden) {
				t.Fatalf("search with spoofed headers leaked %q: %s", forbidden, resp.Body)
			}
		}
	})

	// Direct access to B's note id with spoofed headers must still produce the
	// same opaque 404 as a missing id on GET, PUT, PATCH, and DELETE without
	// changing B's note.
	missingID := notesContractMissingNoteID(t, h)
	missingTarget := "/api/v1/notes/" + strconv.FormatInt(missingID, 10)
	foreignTarget := "/api/v1/notes/" + bNote.ID
	attackTitle := "Attack " + runToken
	attackContent := "Attack content " + runToken
	notFoundForbidden := append(append([]string{}, forbiddenB...),
		attackTitle,
		attackContent,
		strconv.Quote(strconv.FormatInt(missingID, 10)),
	)
	operations := []struct {
		name    string
		method  string
		payload any
	}{
		{name: "GET", method: http.MethodGet},
		{name: "PUT", method: http.MethodPut, payload: map[string]string{"title": attackTitle, "content": attackContent}},
		{name: "PATCH", method: http.MethodPatch, payload: map[string]string{"title": attackTitle, "content": attackContent}},
		{name: "DELETE", method: http.MethodDelete},
	}
	var baseline notesContractNotFoundSnapshot
	haveBaseline := false
	for _, op := range operations {
		t.Run("cross-user 404 "+op.name+" ignores spoofed identity headers", func(t *testing.T) {
			missing := notesOwnershipSpoofRequest(t, h.UserA.Client, op.method, missingTarget, op.payload, spoofHeaders)
			foreign := notesOwnershipSpoofRequest(t, h.UserA.Client, op.method, foreignTarget, op.payload, spoofHeaders)
			missingSnap := notesContractAssertNotFound(t, missing, notFoundForbidden...)
			foreignSnap := notesContractAssertNotFound(t, foreign, notFoundForbidden...)
			if foreignSnap != missingSnap {
				t.Fatalf("%s foreign 404 differs from missing 404:\n foreign=%+v\n missing=%+v", op.name, foreignSnap, missingSnap)
			}
			if !haveBaseline {
				baseline = missingSnap
				haveBaseline = true
			} else if missingSnap != baseline {
				t.Fatalf("%s 404 differs from baseline:\n got=%+v\nwant=%+v", op.name, missingSnap, baseline)
			}
			after := loadStoredNote(t, h.Ctx, h.DB, bNoteID)
			if after.userID != bNoteBefore.userID ||
				after.title != bNoteBefore.title ||
				after.content != bNoteBefore.content ||
				!after.updatedAt.UTC().Equal(bNoteBefore.updatedAt.UTC()) {
				t.Fatalf("%s with spoofed headers changed B note: before=%+v after=%+v", op.name, bNoteBefore, after)
			}
			if got := idorCountUserNotes(t, h, h.UserB.ID); got != bCountBefore {
				t.Fatalf("%s with spoofed headers changed B note count: got %d, want %d", op.name, got, bCountBefore)
			}
		})
	}
	if !haveBaseline {
		t.Fatal("no 404 baseline recorded")
	}

	// B still reads the untouched note through its own session.
	ownerResp := h.UserB.Client.Do(t, http.MethodGet, "/api/v1/notes/"+bNote.ID, "")
	ownerData, _ := notesContractAssertSuccess(t, ownerResp, http.StatusOK)
	gotB := notesContractDecodeNote(t, ownerData)
	if gotB.ID != bNote.ID || gotB.UserID != h.UserB.IDString || gotB.Title != bTitle || gotB.Content != bContent {
		t.Fatalf("user B note after spoofed-header attempts = %+v, want original %q/%q", gotB, bTitle, bContent)
	}
}
