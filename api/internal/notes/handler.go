package notes

import (
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"

	"peo.local/app/internal/auth"
	"peo.local/app/internal/httpapi"
)

// Note read API error contract. Missing notes, notes owned by another user,
// and invalid note identifiers all produce this identical opaque response.
const (
	CodeNotFound    = "NOT_FOUND"
	MessageNotFound = "Note not found"
)

// noteResponse is the public JSON projection of a note. Identifiers use the
// same decimal-string representation as the authentication API, and
// timestamps are RFC3339 in UTC.
type noteResponse struct {
	ID        string `json:"id"`
	UserID    string `json:"user_id"`
	Title     string `json:"title"`
	Content   string `json:"content"`
	CreatedAt string `json:"created_at"`
	UpdatedAt string `json:"updated_at"`
}

// Handler exposes the protected note read endpoints.
type Handler struct {
	store Store
}

// NewHandler returns a notes HTTP handler backed by store.
func NewHandler(store Store) *Handler {
	return &Handler{store: store}
}

// List handles GET /api/v1/notes. It returns only notes owned by the
// authenticated session user, always as a JSON array ([] when empty).
func (h *Handler) List(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")

	principal, ok := auth.PrincipalFromContext(r.Context())
	if !ok {
		httpapi.WriteError(w, r, httpapi.Unauthenticated())
		return
	}
	if h == nil || h.store == nil {
		httpapi.WriteError(w, r, httpapi.Internal(errors.New("notes handler store is not configured")))
		return
	}

	records, err := h.store.List(r.Context(), principal.UserID)
	if err != nil {
		httpapi.WriteError(w, r, httpapi.Internal(err))
		return
	}

	data := make([]noteResponse, 0, len(records))
	for _, record := range records {
		data = append(data, toNoteResponse(record))
	}
	httpapi.WriteSuccess(w, r, http.StatusOK, data)
}

// Get handles GET /api/v1/notes/{id}. Identity comes exclusively from the
// session principal, and the note is fetched by both id and session user id.
// A missing note, another user's note, and an invalid id all map to the same
// opaque 404 NOT_FOUND response.
func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")

	principal, ok := auth.PrincipalFromContext(r.Context())
	if !ok {
		httpapi.WriteError(w, r, httpapi.Unauthenticated())
		return
	}

	noteID, ok := parseNoteID(chi.URLParam(r, "id"))
	if !ok {
		httpapi.WriteError(w, r, noteNotFoundError())
		return
	}
	if h == nil || h.store == nil {
		httpapi.WriteError(w, r, httpapi.Internal(errors.New("notes handler store is not configured")))
		return
	}

	record, err := h.store.Get(r.Context(), principal.UserID, noteID)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			httpapi.WriteError(w, r, noteNotFoundError())
			return
		}
		httpapi.WriteError(w, r, httpapi.Internal(err))
		return
	}
	httpapi.WriteSuccess(w, r, http.StatusOK, toNoteResponse(record))
}

func noteNotFoundError() *httpapi.APIError {
	return &httpapi.APIError{
		Status:  http.StatusNotFound,
		Code:    CodeNotFound,
		Message: MessageNotFound,
	}
}

func parseNoteID(raw string) (int64, bool) {
	if raw == "" {
		return 0, false
	}
	for i := 0; i < len(raw); i++ {
		if raw[i] < '0' || raw[i] > '9' {
			return 0, false
		}
	}
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id <= 0 {
		return 0, false
	}
	return id, true
}

func toNoteResponse(note Note) noteResponse {
	return noteResponse{
		ID:        strconv.FormatInt(note.ID, 10),
		UserID:    strconv.FormatInt(note.UserID, 10),
		Title:     note.Title,
		Content:   note.Content,
		CreatedAt: note.CreatedAt.UTC().Format(time.RFC3339Nano),
		UpdatedAt: note.UpdatedAt.UTC().Format(time.RFC3339Nano),
	}
}
