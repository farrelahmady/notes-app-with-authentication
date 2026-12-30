package tests

import (
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"
)

// idorSuccessSnapshot is the comparable response shape for owner-scoped
// success responses after normalizing only the request-scoped requestId.
type idorSuccessSnapshot struct {
	StatusCode     int
	ContentType    string
	CacheControl   string
	NormalizedBody string
}

// idorSearchExistenceSnapshot performs a scoped search request through the real
// router and returns the normalized response snapshot after asserting the
// success envelope, empty owner-scoped result, and absence of B's data or any
// count/pagination metadata.
func idorSearchExistenceSnapshot(
	t *testing.T,
	client *integrationClient,
	q string,
	forbidden ...string,
) (idorSuccessSnapshot, []notesReadNoteJSON) {
	t.Helper()
	target := "/api/v1/notes?" + url.Values{"q": {q}}.Encode()
	resp := client.Do(t, http.MethodGet, target, "")
	data, requestID := notesContractAssertSuccess(t, resp, http.StatusOK)
	list := notesContractDecodeList(t, data)
	body := string(resp.Body)
	assertNoInternalLeak(t, body, forbidden...)
	for _, marker := range []string{`"total"`, `"count"`, `"pagination"`, `"nextCursor"`} {
		if strings.Contains(body, marker) {
			t.Fatalf("search q=%q response leaked metadata %s: %s", q, marker, body)
		}
	}
	for _, secret := range forbidden {
		if secret != "" && strings.Contains(body, secret) {
			t.Fatalf("search q=%q response leaked %q: %s", q, secret, body)
		}
	}
	normalized := strings.ReplaceAll(body, `"`+requestID+`"`, `"<requestId>"`)
	return idorSuccessSnapshot{
		StatusCode:     resp.StatusCode,
		ContentType:    resp.Header.Get("Content-Type"),
		CacheControl:   resp.Header.Get("Cache-Control"),
		NormalizedBody: normalized,
	}, list
}

// TestNotesIDORCrossUserSearchExistenceIndistinguishabilityIntegration proves
// that a user's search response cannot reveal whether another user's note
// matches the query: searching for B-only title/content tokens produces the
// same 200 empty response shape as searching for a token that exists nowhere,
// with no B identifiers, secrets, or count/pagination metadata.
func TestNotesIDORCrossUserSearchExistenceIndistinguishabilityIntegration(t *testing.T) {
	h := newIntegrationHarness(t)

	runToken := strings.ReplaceAll(h.RunID, "-", "")
	sharedKeyword := "sharedreg" + randomSuffix(t)
	bTitleToken := "btitlereg" + runToken
	bContentToken := "bcontentreg" + runToken
	nonexistentToken := "nohitreg" + randomSuffix(t)
	for _, query := range []string{sharedKeyword, bTitleToken, bContentToken, nonexistentToken} {
		if len([]rune(query)) > 100 {
			t.Fatalf("test search query %q exceeds 100 code points", query)
		}
	}

	// A1 and A2 belong to A; B1 belongs to B and carries the B-only tokens plus
	// the shared keyword so mixed-match scoping is exercised.
	a1 := idorCreateNote(
		t,
		h.UserA,
		"A1 "+sharedKeyword,
		"A1 content "+runToken,
	)
	a2 := idorCreateNote(
		t,
		h.UserA,
		"A2 "+runToken,
		"A2 content "+runToken,
	)
	b1 := idorCreateNote(
		t,
		h.UserB,
		"B1 "+sharedKeyword+" "+bTitleToken,
		"B1 content "+sharedKeyword+" "+bContentToken,
	)

	b1Before := loadStoredNote(t, h.Ctx, h.DB, b1.ID)
	countABefore := idorCountUserNotes(t, h, h.UserA.ID)
	countBBefore := idorCountUserNotes(t, h, h.UserB.ID)
	if countABefore != 3 || countBBefore != 2 {
		t.Fatalf("fixture note counts A=%d B=%d, want A=3 (NoteA,A1,A2) B=2 (NoteB,B1)", countABefore, countBBefore)
	}

	forbidden := []string{
		b1.Title,
		b1.Content,
		bTitleToken,
		bContentToken,
		h.UserB.Email,
		strconv.Quote(b1.IDString),
	}
	baseline, baselineList := idorSearchExistenceSnapshot(t, h.UserA.Client, nonexistentToken, forbidden...)
	if len(baselineList) != 0 {
		t.Fatalf("user A search for nonexistent token returned %+v, want empty", baselineList)
	}

	for _, tc := range []struct {
		name string
		q    string
	}{
		{name: "B1 title token", q: bTitleToken},
		{name: "B1 content token", q: bContentToken},
	} {
		t.Run("empty result is indistinguishable for "+tc.name, func(t *testing.T) {
			snapshot, list := idorSearchExistenceSnapshot(t, h.UserA.Client, tc.q, forbidden...)
			if len(list) != 0 {
				t.Fatalf("user A search q=%q returned %+v, want empty", tc.q, list)
			}
			if snapshot != baseline {
				t.Fatalf(
					"user A search q=%q differs from nonexistent-token search:\n got=%+v\nwant=%+v",
					tc.q, snapshot, baseline,
				)
			}
		})
	}

	// Shared keyword matches both A1 and B1, but A must receive only A1.
	t.Run("shared keyword returns only A", func(t *testing.T) {
		list := idorSearchNotes(t, h.UserA.Client, sharedKeyword, forbidden...)
		if len(list) != 1 || list[0].ID != a1.IDString || list[0].UserID != h.UserA.IDString {
			t.Fatalf("user A shared search = %+v, want only A1 %s", list, a1.IDString)
		}
		if list[0].ID == b1.IDString || list[0].Title == b1.Title || list[0].Content == b1.Content {
			t.Fatalf("user A shared search leaked user B note: %+v", list[0])
		}
	})

	// A's list must only contain A's notes and no B data or count metadata.
	t.Run("list remains owner scoped", func(t *testing.T) {
		resp := h.UserA.Client.Do(t, http.MethodGet, "/api/v1/notes", "")
		data, _ := notesContractAssertSuccess(t, resp, http.StatusOK)
		list := notesContractDecodeList(t, data)
		if len(list) != countABefore {
			t.Fatalf("user A list len = %d, want %d: %+v", len(list), countABefore, list)
		}
		seen := make(map[string]bool, len(list))
		for _, item := range list {
			if item.UserID != h.UserA.IDString {
				t.Fatalf("user A list item user_id = %q, want %q", item.UserID, h.UserA.IDString)
			}
			if item.ID == b1.IDString || item.Title == b1.Title || item.Content == b1.Content {
				t.Fatalf("user A list leaked user B note: %+v", item)
			}
			seen[item.ID] = true
		}
		for _, wantID := range []string{h.NoteA.IDString, a1.IDString, a2.IDString} {
			if !seen[wantID] {
				t.Fatalf("user A list missing note %s: %+v", wantID, list)
			}
		}
		body := string(resp.Body)
		for _, secret := range forbidden {
			if secret != "" && strings.Contains(body, secret) {
				t.Fatalf("user A list response leaked %q: %s", secret, body)
			}
		}
	})

	// B can still find only its own note by its token, and B1 is unchanged in
	// both the API and direct SQL after all A search/list attempts.
	t.Run("B traversal and integrity stay intact", func(t *testing.T) {
		listB := idorSearchNotes(
			t,
			h.UserB.Client,
			bTitleToken,
			a1.Title,
			a1.Content,
			a2.Title,
			a2.Content,
			h.UserA.Email,
			strconv.Quote(a1.IDString),
		)
		if len(listB) != 1 || listB[0].ID != b1.IDString || listB[0].UserID != h.UserB.IDString {
			t.Fatalf("user B token search = %+v, want only B1 %s", listB, b1.IDString)
		}
		idorAssertB1Intact(t, h, b1, b1Before, countBBefore)
	})
}
