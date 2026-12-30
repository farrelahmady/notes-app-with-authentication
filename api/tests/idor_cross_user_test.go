package tests

import (
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"
)

// idorCreateNote creates a note through the production POST endpoint using the
// user's cookie-jar client and verifies the persisted ownership projection.
func idorCreateNote(t *testing.T, user *integrationUser, title, content string) integrationNote {
	t.Helper()
	resp := user.Client.DoJSON(t, http.MethodPost, "/api/v1/notes", map[string]string{
		"title":   title,
		"content": content,
	})
	data, _ := notesContractAssertSuccess(t, resp, http.StatusCreated)
	decoded := notesContractDecodeNote(t, data)
	if decoded.UserID != user.IDString {
		t.Fatalf("created note user_id = %q, want session owner %q", decoded.UserID, user.IDString)
	}
	id, err := strconv.ParseInt(decoded.ID, 10, 64)
	if err != nil || id <= 0 {
		t.Fatalf("created note id = %q, want positive decimal string", decoded.ID)
	}
	userID, err := strconv.ParseInt(decoded.UserID, 10, 64)
	if err != nil || userID <= 0 {
		t.Fatalf("created note user_id = %q, want positive decimal string", decoded.UserID)
	}
	note := integrationNote{
		ID:           id,
		IDString:     decoded.ID,
		UserID:       userID,
		UserIDString: decoded.UserID,
		Title:        decoded.Title,
		Content:      decoded.Content,
		CreatedAt:    decoded.CreatedAt,
		UpdatedAt:    decoded.UpdatedAt,
	}
	if note.Title != strings.TrimSpace(title) || note.Content != content {
		t.Fatalf("created note = %+v, want title %q and verbatim content %q", note, strings.TrimSpace(title), content)
	}
	return note
}

// idorCountUserNotes reads the exact note count for userID directly from
// PostgreSQL so list and search assertions do not trust application metadata.
func idorCountUserNotes(t *testing.T, h *integrationHarness, userID int64) int {
	t.Helper()
	var count int
	if err := h.DB.QueryRowContext(h.Ctx, `SELECT count(*) FROM notes WHERE user_id = $1`, userID).Scan(&count); err != nil {
		t.Fatalf("count notes for user %d: %v", userID, err)
	}
	return count
}

// idorSearchNotes performs a scoped GET /api/v1/notes?q=... request and verifies
// that none of the forbidden markers appear anywhere in the raw response body.
func idorSearchNotes(t *testing.T, client *integrationClient, q string, forbidden ...string) []notesReadNoteJSON {
	t.Helper()
	target := "/api/v1/notes?" + url.Values{"q": {q}}.Encode()
	resp := client.Do(t, http.MethodGet, target, "")
	data, _ := notesContractAssertSuccess(t, resp, http.StatusOK)
	body := string(resp.Body)
	for _, marker := range forbidden {
		if marker != "" && strings.Contains(body, marker) {
			t.Fatalf("search q=%q response leaked %q: %s", q, marker, body)
		}
	}
	return notesContractDecodeList(t, data)
}

// idorAssertB1Intact verifies after each cross-user attempt that user B can
// still read B1 through the API with its original values, that the direct SQL
// row still exists with the original owner/title/content/timestamps, and that
// the number of notes owned by B did not change.
func idorAssertB1Intact(
	t *testing.T,
	h *integrationHarness,
	b1 integrationNote,
	wantRow storedNoteRow,
	wantBCount int,
) {
	t.Helper()

	resp := h.UserB.Client.Do(t, http.MethodGet, "/api/v1/notes/"+b1.IDString, "")
	data, _ := notesContractAssertSuccess(t, resp, http.StatusOK)
	got := notesContractDecodeNote(t, data)
	if got.ID != b1.IDString ||
		got.UserID != h.UserB.IDString ||
		got.Title != b1.Title ||
		got.Content != b1.Content ||
		got.CreatedAt != b1.CreatedAt ||
		got.UpdatedAt != b1.UpdatedAt {
		t.Fatalf("user B note after cross-user attempt = %+v, want %+v", got, b1)
	}

	var id, userID int64
	var title, content string
	var createdAt, updatedAt time.Time
	if err := h.DB.QueryRowContext(
		h.Ctx,
		`SELECT id, user_id, title, content, created_at, updated_at FROM notes WHERE id = $1`,
		b1.ID,
	).Scan(&id, &userID, &title, &content, &createdAt, &updatedAt); err != nil {
		t.Fatalf("direct SQL load note %d after cross-user attempt: %v", b1.ID, err)
	}
	if id != wantRow.id ||
		userID != wantRow.userID ||
		title != wantRow.title ||
		content != wantRow.content ||
		!createdAt.UTC().Equal(wantRow.createdAt.UTC()) ||
		!updatedAt.UTC().Equal(wantRow.updatedAt.UTC()) {
		t.Fatalf("direct SQL note %d changed after cross-user attempt: before=%+v after=(%d,%d,%q,%q,%v,%v)",
			b1.ID, wantRow, id, userID, title, content, createdAt, updatedAt)
	}

	if gotCount := idorCountUserNotes(t, h, h.UserB.ID); gotCount != wantBCount {
		t.Fatalf("user B note count after cross-user attempt = %d, want %d", gotCount, wantBCount)
	}
	if after := loadStoredNote(t, h.Ctx, h.DB, b1.ID); after.id != wantRow.id ||
		after.userID != wantRow.userID ||
		after.title != wantRow.title ||
		after.content != wantRow.content ||
		!after.createdAt.UTC().Equal(wantRow.createdAt.UTC()) ||
		!after.updatedAt.UTC().Equal(wantRow.updatedAt.UTC()) {
		t.Fatalf("stored note %d changed after cross-user attempt: before=%+v after=%+v", b1.ID, wantRow, after)
	}
}

func TestNotesIDORCrossUserMatrixHarnessIntegration(t *testing.T) {
	h := newIntegrationHarness(t)

	runToken := strings.ReplaceAll(h.RunID, "-", "")
	sharedKeyword := "sharedkeyword" + randomSuffix(t)
	tokenBTitle := "secretbtitle" + runToken
	tokenBContent := "secretbcontent" + runToken
	tokenA1 := "secreta1" + runToken
	tokenA2 := "secreta2" + runToken
	for _, query := range []string{sharedKeyword, tokenBTitle, tokenBContent} {
		if len([]rune(query)) > 100 {
			t.Fatalf("test search query %q exceeds 100 code points", query)
		}
	}

	// Fixture notes A1, A2, and B1 are all created through the real endpoint
	// with each owner's own session cookie. B1 carries unique title/content
	// tokens, and both A1 and B1 carry a shared keyword so mixed search results
	// exercise owner scoping.
	a1 := idorCreateNote(
		t,
		h.UserA,
		"A1 "+sharedKeyword,
		"Isi A1 "+tokenA1,
	)
	a2 := idorCreateNote(
		t,
		h.UserA,
		"A2 "+runToken,
		"Isi A2 "+tokenA2,
	)
	b1 := idorCreateNote(
		t,
		h.UserB,
		"B1 "+sharedKeyword+" "+tokenBTitle,
		"Isi B1 "+sharedKeyword+" "+tokenBContent,
	)
	if a1.ID == a2.ID || a1.ID == b1.ID || a2.ID == b1.ID {
		t.Fatalf("fixture note ids collide: A1=%d A2=%d B1=%d", a1.ID, a2.ID, b1.ID)
	}

	noteB1Before := loadStoredNote(t, h.Ctx, h.DB, b1.ID)
	countABefore := idorCountUserNotes(t, h, h.UserA.ID)
	countBBefore := idorCountUserNotes(t, h, h.UserB.ID)
	if countABefore != 3 || countBBefore != 2 {
		t.Fatalf("fixture note counts A=%d B=%d, want A=3 (NoteA,A1,A2) B=2 (NoteB,B1)", countABefore, countBBefore)
	}

	// List: A receives only A's notes and exact A count; B still sees B1.
	t.Run("list", func(t *testing.T) {
		listAResp := h.UserA.Client.Do(t, http.MethodGet, "/api/v1/notes", "")
		listAData, _ := notesContractAssertSuccess(t, listAResp, http.StatusOK)
		listABody := string(listAResp.Body)
		for _, forbidden := range []string{
			b1.Title,
			b1.Content,
			tokenBTitle,
			tokenBContent,
			h.UserB.Email,
			strconv.Quote(b1.IDString),
		} {
			if strings.Contains(listABody, forbidden) {
				t.Fatalf("user A list leaked %q: %s", forbidden, listABody)
			}
		}
		listA := notesContractDecodeList(t, listAData)
		if len(listA) != countABefore {
			t.Fatalf("user A list len = %d, want %d: %+v", len(listA), countABefore, listA)
		}
		seenA := make(map[string]bool, len(listA))
		for _, item := range listA {
			if item.UserID != h.UserA.IDString {
				t.Fatalf("user A list item user_id = %q, want %q: %+v", item.UserID, h.UserA.IDString, item)
			}
			if item.ID == b1.IDString || item.Title == b1.Title || item.Content == b1.Content {
				t.Fatalf("user A list leaked user B note: %+v", item)
			}
			seenA[item.ID] = true
		}
		for _, want := range []string{h.NoteA.IDString, a1.IDString, a2.IDString} {
			if !seenA[want] {
				t.Fatalf("user A list missing note %s: %+v", want, listA)
			}
		}
		if len(seenA) != countABefore {
			t.Fatalf("user A list unique ids = %d, want %d", len(seenA), countABefore)
		}

		listBResp := h.UserB.Client.Do(t, http.MethodGet, "/api/v1/notes", "")
		listBData, _ := notesContractAssertSuccess(t, listBResp, http.StatusOK)
		listB := notesContractDecodeList(t, listBData)
		if len(listB) != countBBefore {
			t.Fatalf("user B list len = %d, want %d: %+v", len(listB), countBBefore, listB)
		}
		seenB := make(map[string]bool, len(listB))
		for _, item := range listB {
			if item.UserID != h.UserB.IDString {
				t.Fatalf("user B list item user_id = %q, want %q: %+v", item.UserID, h.UserB.IDString, item)
			}
			if item.ID == a1.IDString || item.ID == a2.IDString || item.ID == h.NoteA.IDString {
				t.Fatalf("user B list leaked user A note: %+v", item)
			}
			seenB[item.ID] = true
		}
		if !seenB[b1.IDString] || !seenB[h.NoteB.IDString] {
			t.Fatalf("user B list = %+v, want B1 and seeded note", listB)
		}
		idorAssertB1Intact(t, h, b1, noteB1Before, countBBefore)
	})

	// Search: A cannot find B1 by title token, content token, or shared keyword;
	// shared keyword returns only A's matching note even though B1 also matches.
	t.Run("search", func(t *testing.T) {
		searchForbidden := []string{
			b1.Title,
			b1.Content,
			tokenBTitle,
			tokenBContent,
			h.UserB.Email,
			strconv.Quote(b1.IDString),
		}
		for _, tc := range []struct {
			name string
			q    string
			want []string
		}{
			{name: "B1 title token", q: tokenBTitle, want: nil},
			{name: "B1 content token", q: tokenBContent, want: nil},
			{name: "shared keyword mixed match", q: sharedKeyword, want: []string{a1.IDString}},
		} {
			t.Run(tc.name, func(t *testing.T) {
				list := idorSearchNotes(t, h.UserA.Client, tc.q, searchForbidden...)
				if len(list) != len(tc.want) {
					t.Fatalf("user A search q=%q len = %d, want %d: %+v", tc.q, len(list), len(tc.want), list)
				}
				for i, wantID := range tc.want {
					if list[i].ID != wantID {
						t.Fatalf("user A search q=%q[%d].id = %q, want %q", tc.q, i, list[i].ID, wantID)
					}
				}
				for _, item := range list {
					if item.UserID != h.UserA.IDString {
						t.Fatalf("user A search q=%q item user_id = %q, want %q", tc.q, item.UserID, h.UserA.IDString)
					}
					if item.ID == b1.IDString || item.Title == b1.Title || item.Content == b1.Content {
						t.Fatalf("user A search q=%q leaked user B note: %+v", tc.q, item)
					}
				}
			})
		}
		// Sanity check that B still finds only its own matching note with the
		// same shared keyword.
		listBShared := idorSearchNotes(
			t,
			h.UserB.Client,
			sharedKeyword,
			a1.Title,
			a1.Content,
			tokenA1,
			tokenA2,
			h.UserA.Email,
			strconv.Quote(a1.IDString),
		)
		if len(listBShared) != 1 || listBShared[0].ID != b1.IDString || listBShared[0].UserID != h.UserB.IDString {
			t.Fatalf("user B shared search = %+v, want only B1 %s", listBShared, b1.IDString)
		}
		idorAssertB1Intact(t, h, b1, noteB1Before, countBBefore)
	})

	// Detail, update, and delete: A's attempts against B1 return the exact same
	// opaque 404 envelope as A's requests for a nonexistent valid note id. After
	// each attempt, B's API view and the direct SQL row must be unchanged.
	missingID := notesContractMissingNoteID(t, h)
	missingTarget := "/api/v1/notes/" + strconv.FormatInt(missingID, 10)
	b1Target := "/api/v1/notes/" + b1.IDString
	attackTitle := fmt.Sprintf("[%s] IDOR attack title", h.RunID)
	attackContent := fmt.Sprintf("[%s] IDOR attack content", h.RunID)

	notFoundForbidden := []string{
		b1.Title,
		b1.Content,
		tokenBTitle,
		tokenBContent,
		attackTitle,
		attackContent,
		h.UserA.Email,
		h.UserB.Email,
		strconv.Quote(b1.IDString),
		strconv.Quote(h.UserB.IDString),
		strconv.Quote(strconv.FormatInt(missingID, 10)),
	}
	var baseline notesContractNotFoundSnapshot
	haveBaseline := false
	compareNotFound := func(t *testing.T, label string, resp *integrationResponse) {
		t.Helper()
		snapshot := notesContractAssertNotFound(t, resp, notFoundForbidden...)
		if !haveBaseline {
			baseline = snapshot
			haveBaseline = true
			return
		}
		if snapshot != baseline {
			t.Fatalf("%s 404 differs:\n got=%+v\nwant=%+v", label, snapshot, baseline)
		}
	}

	// Detail attempt and post-attempt verification.
	t.Run("detail", func(t *testing.T) {
		compareNotFound(t, "GET missing id by A", h.UserA.Client.Do(t, http.MethodGet, missingTarget, ""))
		compareNotFound(t, "GET foreign B1 by A", h.UserA.Client.Do(t, http.MethodGet, b1Target, ""))
		idorAssertB1Intact(t, h, b1, noteB1Before, countBBefore)
	})

	// Update attempt and post-attempt verification.
	t.Run("update", func(t *testing.T) {
		payload := map[string]string{"title": attackTitle, "content": attackContent}
		compareNotFound(t, "PUT missing id by A", h.UserA.Client.DoJSON(t, http.MethodPut, missingTarget, payload))
		compareNotFound(t, "PUT foreign B1 by A", h.UserA.Client.DoJSON(t, http.MethodPut, b1Target, payload))
		idorAssertB1Intact(t, h, b1, noteB1Before, countBBefore)

		var attackRows int
		if err := h.DB.QueryRowContext(
			h.Ctx,
			`SELECT count(*) FROM notes WHERE title = $1 OR content = $2`,
			attackTitle,
			attackContent,
		).Scan(&attackRows); err != nil {
			t.Fatalf("count attack rows: %v", err)
		}
		if attackRows != 0 {
			t.Fatalf("attack payload rows = %d, want 0", attackRows)
		}
	})

	// Delete attempt and post-attempt verification.
	t.Run("delete", func(t *testing.T) {
		compareNotFound(t, "DELETE missing id by A", h.UserA.Client.Do(t, http.MethodDelete, missingTarget, ""))
		compareNotFound(t, "DELETE foreign B1 by A", h.UserA.Client.Do(t, http.MethodDelete, b1Target, ""))
		idorAssertB1Intact(t, h, b1, noteB1Before, countBBefore)
	})

	if !haveBaseline {
		t.Fatal("no 404 snapshot recorded")
	}

	// Final sanity check: after every cross-user attempt, B still reads B1 with
	// its initial values through detail and list, and the row is still owned by B.
	idorAssertB1Intact(t, h, b1, noteB1Before, countBBefore)
	listBResp := h.UserB.Client.Do(t, http.MethodGet, "/api/v1/notes", "")
	listBData, _ := notesContractAssertSuccess(t, listBResp, http.StatusOK)
	listB := notesContractDecodeList(t, listBData)
	if len(listB) != countBBefore {
		t.Fatalf("user B final list len = %d, want %d: %+v", len(listB), countBBefore, listB)
	}
	foundB1 := false
	for _, item := range listB {
		if item.ID == b1.IDString && item.UserID == h.UserB.IDString &&
			item.Title == b1.Title && item.Content == b1.Content {
			foundB1 = true
		}
	}
	if !foundB1 {
		t.Fatalf("user B final list = %+v, want intact B1 %s", listB, b1.IDString)
	}
}
