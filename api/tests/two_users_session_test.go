package tests

import (
	"database/sql"
	"encoding/hex"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"peo.local/app/internal/auth"
	"peo.local/app/internal/auth/session"
)

// twoUsersRawRequest sends a single request against the integration server
// without a cookie jar so tests can replay a captured (expired or revoked)
// session cookie after logout/expiry.
func twoUsersRawRequest(
	t *testing.T,
	method, target, cookieHeader, body string,
) *integrationResponse {
	t.Helper()
	var reader io.Reader
	if body != "" {
		reader = strings.NewReader(body)
	}
	req, err := http.NewRequest(method, target, reader)
	if err != nil {
		t.Fatalf("build raw request %s %s: %v", method, target, err)
	}
	if cookieHeader != "" {
		req.Header.Set("Cookie", cookieHeader)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	client := &http.Client{Timeout: 15 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("raw request %s %s: %v", method, target, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read raw response %s %s: %v", method, target, err)
	}
	return &integrationResponse{
		StatusCode: resp.StatusCode,
		Header:     resp.Header.Clone(),
		Body:       raw,
	}
}

func TestTwoUsersSessionLifecycleAndOwnershipIntegration(t *testing.T) {
	h := newIntegrationHarness(t)

	cookieA := h.UserA.Client.Cookie(t, auth.SessionCookieName)
	cookieB := h.UserB.Client.Cookie(t, auth.SessionCookieName)
	if cookieA == nil || cookieA.Value == "" || cookieB == nil || cookieB.Value == "" {
		t.Fatal("fixture users must have active session cookies")
	}
	if cookieA.Value == cookieB.Value {
		t.Fatal("fixture users must not share a session token")
	}
	tokenA := cookieA.Value
	tokenB := cookieB.Value

	bNoteBefore := loadStoredNote(t, h.Ctx, h.DB, h.NoteB.ID)
	aNoteBefore := loadStoredNote(t, h.Ctx, h.DB, h.NoteA.ID)

	// Every protected route must return the same JSON 401 envelope without a
	// session cookie, without HTML, redirects, or 500s.
	protectedRequests := []struct {
		name   string
		method string
		target string
		body   string
	}{
		{name: "session", method: http.MethodGet, target: "/api/v1/auth/session"},
		{name: "logout", method: http.MethodPost, target: "/api/v1/auth/logout"},
		{name: "list", method: http.MethodGet, target: "/api/v1/notes"},
		{name: "create", method: http.MethodPost, target: "/api/v1/notes", body: `{"title":"T","content":"C"}`},
		{name: "get", method: http.MethodGet, target: "/api/v1/notes/" + h.NoteA.IDString},
		{name: "put", method: http.MethodPut, target: "/api/v1/notes/" + h.NoteA.IDString, body: `{"title":"T","content":"C"}`},
		{name: "patch", method: http.MethodPatch, target: "/api/v1/notes/" + h.NoteA.IDString, body: `{"title":"T","content":"C"}`},
		{name: "delete", method: http.MethodDelete, target: "/api/v1/notes/" + h.NoteA.IDString},
	}
	for _, tc := range protectedRequests {
		t.Run("unauthenticated "+tc.name, func(t *testing.T) {
			resp := h.Anonymous.Do(t, tc.method, tc.target, tc.body)
			notesSearchContractAssertUnauthorized(t, resp, tokenA, tokenB, h.UserA.Email, h.UserB.Email)
		})
	}

	// A must receive the exact same opaque 404 envelope for B's note as for a
	// missing note across GET, PUT, PATCH, and DELETE, and B's data must never
	// appear or change.
	missingID := notesContractMissingNoteID(t, h)
	missingTarget := "/api/v1/notes/" + strconv.FormatInt(missingID, 10)
	foreignTarget := "/api/v1/notes/" + h.NoteB.IDString
	forbiddenB := []string{
		h.NoteB.Title,
		h.NoteB.Content,
		h.UserB.Email,
		strconv.Quote(h.NoteB.IDString),
		strconv.Quote(h.UserB.IDString),
		strconv.Quote(strconv.FormatInt(missingID, 10)),
	}
	attackPayload := map[string]string{
		"title":   "Attack " + h.RunID,
		"content": "Attack content " + h.RunID,
	}
	operations := []struct {
		name string
		do   func(target string) *integrationResponse
	}{
		{
			name: "GET",
			do: func(target string) *integrationResponse {
				return h.UserA.Client.Do(t, http.MethodGet, target, "")
			},
		},
		{
			name: "PUT",
			do: func(target string) *integrationResponse {
				return h.UserA.Client.DoJSON(t, http.MethodPut, target, attackPayload)
			},
		},
		{
			name: "PATCH",
			do: func(target string) *integrationResponse {
				return h.UserA.Client.DoJSON(t, http.MethodPatch, target, attackPayload)
			},
		},
		{
			name: "DELETE",
			do: func(target string) *integrationResponse {
				return h.UserA.Client.Do(t, http.MethodDelete, target, "")
			},
		},
	}
	for _, op := range operations {
		t.Run("cross-user 404 "+op.name, func(t *testing.T) {
			missing := notesContractAssertNotFound(t, op.do(missingTarget), forbiddenB...)
			foreign := notesContractAssertNotFound(t, op.do(foreignTarget), forbiddenB...)
			if foreign != missing {
				t.Fatalf(
					"%s foreign 404 differs from missing 404:\n foreign=%+v\n missing=%+v",
					op.name, foreign, missing,
				)
			}
			if got := loadStoredNote(t, h.Ctx, h.DB, h.NoteB.ID); got.id != bNoteBefore.id ||
				got.userID != bNoteBefore.userID ||
				got.title != bNoteBefore.title ||
				got.content != bNoteBefore.content ||
				!got.updatedAt.UTC().Equal(bNoteBefore.updatedAt.UTC()) {
				t.Fatalf("%s cross-user attempt changed B note: before=%+v after=%+v", op.name, bNoteBefore, got)
			}
		})
	}

	// List and search are strictly owner-scoped for both users.
	t.Run("list and search isolation", func(t *testing.T) {
		listResp := h.UserA.Client.Do(t, http.MethodGet, "/api/v1/notes", "")
		listData, _ := notesContractAssertSuccess(t, listResp, http.StatusOK)
		listA := notesContractDecodeList(t, listData)
		if len(listA) != 1 || listA[0].ID != h.NoteA.IDString || listA[0].UserID != h.UserA.IDString {
			t.Fatalf("user A list = %+v, want only seeded note A", listA)
		}
		for _, forbidden := range forbiddenB {
			if forbidden != "" && strings.Contains(string(listResp.Body), forbidden) {
				t.Fatalf("user A list leaked %q: %s", forbidden, listResp.Body)
			}
		}

		searchResp := h.UserA.Client.Do(t, http.MethodGet, "/api/v1/notes?q="+h.RunID, "")
		searchData, _ := notesContractAssertSuccess(t, searchResp, http.StatusOK)
		searchA := notesContractDecodeList(t, searchData)
		if len(searchA) != 1 || searchA[0].ID != h.NoteA.IDString || searchA[0].UserID != h.UserA.IDString {
			t.Fatalf("user A search = %+v, want only seeded note A", searchA)
		}

		listBResp := h.UserB.Client.Do(t, http.MethodGet, "/api/v1/notes", "")
		listBData, _ := notesContractAssertSuccess(t, listBResp, http.StatusOK)
		listB := notesContractDecodeList(t, listBData)
		if len(listB) != 1 || listB[0].ID != h.NoteB.IDString || listB[0].UserID != h.UserB.IDString {
			t.Fatalf("user B list = %+v, want only seeded note B", listB)
		}
		if got := loadStoredNote(t, h.Ctx, h.DB, h.NoteA.ID); got.id != aNoteBefore.id ||
			got.userID != aNoteBefore.userID ||
			got.title != aNoteBefore.title ||
			got.content != aNoteBefore.content {
			t.Fatalf("user A note changed by isolation checks: before=%+v after=%+v", aNoteBefore, got)
		}
	})

	// Deterministic expiry simulation: move A's current session expiry into the
	// past with a direct UPDATE (no production bypass endpoint).
	tokenAHash := session.HashToken(tokenA)
	var sessionAID int64
	if err := h.DB.QueryRowContext(
		h.Ctx,
		`SELECT id FROM sessions WHERE token_hash = $1`,
		hex.EncodeToString(tokenAHash[:]),
	).Scan(&sessionAID); err != nil {
		t.Fatalf("load A session id: %v", err)
	}
	if _, err := h.DB.ExecContext(
		h.Ctx,
		`UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE id = $1`,
		sessionAID,
	); err != nil {
		t.Fatalf("expire A session: %v", err)
	}

	expiredCookie := auth.SessionCookieName + "=" + tokenA
	t.Run("expired session rejected 401", func(t *testing.T) {
		for _, tc := range protectedRequests {
			resp := twoUsersRawRequest(t, tc.method, h.BaseURL+tc.target, expiredCookie, tc.body)
			notesSearchContractAssertUnauthorized(t, resp, tokenA, h.NoteA.Title, h.NoteA.Content)
		}
	})
	// B's session and data remain intact while A's expired cookie is rejected.
	assertBSessionAndNoteIntact := func(t *testing.T) {
		t.Helper()
		listResp := h.UserB.Client.Do(t, http.MethodGet, "/api/v1/notes", "")
		listData, _ := notesContractAssertSuccess(t, listResp, http.StatusOK)
		listB := notesContractDecodeList(t, listData)
		if len(listB) != 1 || listB[0].ID != h.NoteB.IDString || listB[0].UserID != h.UserB.IDString {
			t.Fatalf("user B list after A expiry = %+v, want only B note", listB)
		}
		got := loadStoredNote(t, h.Ctx, h.DB, h.NoteB.ID)
		if got.id != bNoteBefore.id ||
			got.userID != bNoteBefore.userID ||
			got.title != bNoteBefore.title ||
			got.content != bNoteBefore.content {
			t.Fatalf("user B note changed after A expiry: before=%+v after=%+v", bNoteBefore, got)
		}
	}
	assertBSessionAndNoteIntact(t)

	// A can log in again through the public endpoint and receives a fresh usable
	// session; replaying the expired token remains rejected.
	loginResp := h.UserA.Client.DoJSON(t, http.MethodPost, "/api/v1/auth/login", map[string]string{
		"email":    h.UserA.Email,
		"password": h.UserA.Password,
	})
	if loginResp.StatusCode != http.StatusOK {
		t.Fatalf("A re-login status = %d, body=%s", loginResp.StatusCode, loginResp.Body)
	}
	newCookieA := h.UserA.Client.Cookie(t, auth.SessionCookieName)
	if newCookieA == nil || newCookieA.Value == "" || newCookieA.Value == tokenA {
		t.Fatalf("A re-login did not replace session cookie: %#v", newCookieA)
	}
	reloginList := h.UserA.Client.Do(t, http.MethodGet, "/api/v1/notes", "")
	reloginData, _ := notesContractAssertSuccess(t, reloginList, http.StatusOK)
	reloginNotes := notesContractDecodeList(t, reloginData)
	if len(reloginNotes) != 1 || reloginNotes[0].ID != h.NoteA.IDString {
		t.Fatalf("A notes after re-login = %+v, want only note A", reloginNotes)
	}
	notesSearchContractAssertUnauthorized(
		t,
		twoUsersRawRequest(t, http.MethodGet, h.BaseURL+"/api/v1/notes", expiredCookie, ""),
		tokenA,
	)

	// Logout revokes B's session server-side via revoked_at before clearing the
	// cookie; replaying the captured old cookie is rejected on every protected
	// route while A's new session stays valid.
	tokenBHash := session.HashToken(tokenB)
	var sessionBID int64
	if err := h.DB.QueryRowContext(
		h.Ctx,
		`SELECT id FROM sessions WHERE token_hash = $1`,
		hex.EncodeToString(tokenBHash[:]),
	).Scan(&sessionBID); err != nil {
		t.Fatalf("load B session id: %v", err)
	}

	logoutResp := h.UserB.Client.Do(t, http.MethodPost, "/api/v1/auth/logout", "")
	if logoutResp.StatusCode != http.StatusNoContent {
		t.Fatalf("logout status = %d, want 204; body=%s", logoutResp.StatusCode, logoutResp.Body)
	}
	if len(logoutResp.Body) != 0 {
		t.Fatalf("logout body = %q, want empty 204 body", logoutResp.Body)
	}
	if got := logoutResp.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("logout Cache-Control = %q, want no-store", got)
	}
	setCookies := logoutResp.Header.Values("Set-Cookie")
	if len(setCookies) != 1 {
		t.Fatalf("logout Set-Cookie = %v, want exactly 1 clearing cookie", setCookies)
	}
	rawSetCookie := setCookies[0]
	for _, attribute := range []string{
		auth.SessionCookieName + "=;",
		"Path=/",
		"Max-Age=0",
		"HttpOnly",
		"SameSite=Lax",
	} {
		if !strings.Contains(rawSetCookie, attribute) {
			t.Fatalf("logout Set-Cookie = %q, missing %q", rawSetCookie, attribute)
		}
	}
	if strings.Contains(strings.ToLower(rawSetCookie), "domain=") {
		t.Fatalf("logout Set-Cookie = %q, must not set Domain", rawSetCookie)
	}
	if h.UserB.Client.Cookie(t, auth.SessionCookieName) != nil {
		t.Fatal("client cookie jar still contains session cookie after logout clearing header")
	}

	var revokedAt sql.NullTime
	if err := h.DB.QueryRowContext(
		h.Ctx,
		`SELECT revoked_at FROM sessions WHERE id = $1`,
		sessionBID,
	).Scan(&revokedAt); err != nil {
		t.Fatalf("load B session after logout: %v", err)
	}
	if !revokedAt.Valid || revokedAt.Time.IsZero() {
		t.Fatal("B session revoked_at after logout is NULL, want revocation timestamp")
	}

	replayCookie := auth.SessionCookieName + "=" + tokenB
	for _, tc := range protectedRequests {
		t.Run("logout replay rejected "+tc.name, func(t *testing.T) {
			resp := twoUsersRawRequest(t, tc.method, h.BaseURL+tc.target, replayCookie, tc.body)
			notesSearchContractAssertUnauthorized(
				t,
				resp,
				tokenB,
				h.NoteB.Title,
				h.NoteB.Content,
				h.UserB.Email,
			)
		})
	}

	// Logout of B must not affect A's fresh session.
	aListResp := h.UserA.Client.Do(t, http.MethodGet, "/api/v1/notes", "")
	aListData, _ := notesContractAssertSuccess(t, aListResp, http.StatusOK)
	aList := notesContractDecodeList(t, aListData)
	if len(aList) != 1 || aList[0].ID != h.NoteA.IDString || aList[0].UserID != h.UserA.IDString {
		t.Fatalf("A list after B logout = %+v, want only note A", aList)
	}
}
