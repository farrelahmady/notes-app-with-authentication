package notes

import (
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"

	"peo.local/app/internal/apierror"
	"peo.local/app/internal/auth"
	"peo.local/app/internal/httpapi"
)

// FieldID is the validation detail key used for invalid note identifiers.
const FieldID = "id"

// Compatibility aliases for the canonical note not-found error contract.
const (
	CodeNotFound    = apierror.CodeNotFound
	MessageNotFound = apierror.MessageNotFound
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

// deleteResponse is the minimal payload returned by DELETE: the deleted note's
// identifier only.
type deleteResponse struct {
	ID string `json:"id"`
}

// Handler exposes the protected note endpoints.
type Handler struct {
	store Store
}

// NewHandler returns a notes HTTP handler backed by store.
func NewHandler(store Store) *Handler {
	return &Handler{store: store}
}

// List handles GET /api/v1/notes. It returns only notes owned by the
// authenticated session user, always as a JSON array ([] when empty). The
// optional q query parameter is validated only after the session principal is
// confirmed; an empty or whitespace-only q uses the normal list path, while a
// non-empty q filters owner-scoped notes by case-insensitive substring.
func (h *Handler) List(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")

	userID, ok := sessionUserID(r)
	if !ok {
		apierror.WriteError(w, r, apierror.UnauthenticatedError())
		return
	}
	if h == nil || h.store == nil {
		apierror.WriteError(w, r, apierror.InternalError(errors.New("notes handler store is not configured")))
		return
	}

	query, validationErr := normalizeSearchQuery(r.URL.Query().Get(FieldQuery))
	if validationErr != nil {
		apierror.WriteError(w, r, validationErr)
		return
	}

	var records []Note
	var err error
	if query == "" {
		records, err = h.store.List(r.Context(), userID)
	} else {
		searcher, ok := h.store.(SearchStore)
		if !ok {
			apierror.WriteError(w, r, apierror.InternalError(errors.New("notes handler store does not support search")))
			return
		}
		records, err = searcher.Search(r.Context(), userID, SearchPattern(query))
	}
	if err != nil {
		apierror.WriteError(w, r, apierror.InternalError(err))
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
// A malformed id produces 400 VALIDATION_ERROR with details.id; a valid id
// that is missing or owned by another user produces the identical opaque 404
// NOT_FOUND response.
func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")

	userID, ok := sessionUserID(r)
	if !ok {
		apierror.WriteError(w, r, apierror.UnauthenticatedError())
		return
	}

	noteID, ok := parseNoteID(chi.URLParam(r, "id"))
	if !ok {
		apierror.WriteError(w, r, invalidNoteIDError())
		return
	}
	if h == nil || h.store == nil {
		apierror.WriteError(w, r, apierror.InternalError(errors.New("notes handler store is not configured")))
		return
	}

	record, err := h.store.Get(r.Context(), userID, noteID)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			apierror.WriteError(w, r, apierror.NotFoundError())
			return
		}
		apierror.WriteError(w, r, apierror.InternalError(err))
		return
	}
	httpapi.WriteSuccess(w, r, http.StatusOK, toNoteResponse(record))
}

// Create handles POST /api/v1/notes. It decodes and validates the payload after
// confirming the session principal, takes the owner exclusively from the
// session, and returns the persisted note as 201.
func (h *Handler) Create(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")

	userID, ok := sessionUserID(r)
	if !ok {
		apierror.WriteError(w, r, apierror.UnauthenticatedError())
		return
	}

	input, decodeErr := decodeNoteRequest(r)
	if decodeErr != nil {
		apierror.WriteError(w, r, decodeErr)
		return
	}
	if h == nil || h.store == nil {
		apierror.WriteError(w, r, apierror.InternalError(errors.New("notes handler store is not configured")))
		return
	}

	record, err := h.store.Create(r.Context(), userID, input.Title, input.Content)
	if err != nil {
		apierror.WriteError(w, r, apierror.InternalError(err))
		return
	}
	httpapi.WriteSuccess(w, r, http.StatusCreated, toNoteResponse(record))
}

// Update handles PUT and PATCH /api/v1/notes/{id}. The id format and payload
// are validated before any lookup or mutation, the owner comes exclusively
// from the session, and a missing note or another user's note both map to the
// same opaque 404 NOT_FOUND response.
func (h *Handler) Update(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")

	userID, ok := sessionUserID(r)
	if !ok {
		apierror.WriteError(w, r, apierror.UnauthenticatedError())
		return
	}

	noteID, ok := parseNoteID(chi.URLParam(r, "id"))
	if !ok {
		apierror.WriteError(w, r, invalidNoteIDError())
		return
	}

	input, decodeErr := decodeNoteRequest(r)
	if decodeErr != nil {
		apierror.WriteError(w, r, decodeErr)
		return
	}
	if h == nil || h.store == nil {
		apierror.WriteError(w, r, apierror.InternalError(errors.New("notes handler store is not configured")))
		return
	}

	record, err := h.store.Update(r.Context(), userID, noteID, input.Title, input.Content)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			apierror.WriteError(w, r, apierror.NotFoundError())
			return
		}
		apierror.WriteError(w, r, apierror.InternalError(err))
		return
	}
	httpapi.WriteSuccess(w, r, http.StatusOK, toNoteResponse(record))
}

// Delete handles DELETE /api/v1/notes/{id}. Ownership is enforced by the
// session-scoped delete. A malformed id produces 400 VALIDATION_ERROR with
// details.id; a missing note or another user's note both map to the identical
// opaque 404 NOT_FOUND response. Success returns the deleted note id only.
func (h *Handler) Delete(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")

	userID, ok := sessionUserID(r)
	if !ok {
		apierror.WriteError(w, r, apierror.UnauthenticatedError())
		return
	}

	noteID, ok := parseNoteID(chi.URLParam(r, "id"))
	if !ok {
		apierror.WriteError(w, r, invalidNoteIDError())
		return
	}
	if h == nil || h.store == nil {
		apierror.WriteError(w, r, apierror.InternalError(errors.New("notes handler store is not configured")))
		return
	}

	deletedID, err := h.store.Delete(r.Context(), userID, noteID)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			apierror.WriteError(w, r, apierror.NotFoundError())
			return
		}
		apierror.WriteError(w, r, apierror.InternalError(err))
		return
	}
	httpapi.WriteSuccess(w, r, http.StatusOK, deleteResponse{ID: strconv.FormatInt(deletedID, 10)})
}

// sessionUserID returns the authenticated principal's positive user ID. A
// missing principal or a non-positive ID is treated as no valid session and
// must fail closed before any parsing, lookup, or mutation.
func sessionUserID(r *http.Request) (int64, bool) {
	if r == nil {
		return 0, false
	}
	principal, ok := auth.PrincipalFromContext(r.Context())
	if !ok || principal.UserID <= 0 {
		return 0, false
	}
	return principal.UserID, true
}

func invalidNoteIDError() *apierror.APIError {
	return apierror.ValidationError(map[string]string{
		FieldID: "ID catatan tidak valid.",
	})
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
