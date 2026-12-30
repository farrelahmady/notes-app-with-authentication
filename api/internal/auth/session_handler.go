package auth

import (
	"errors"
	"net/http"

	"peo.local/app/internal/apierror"
	"peo.local/app/internal/httpapi"
)

// Session handles GET /api/v1/auth/me (and the legacy /api/v1/auth/session
// alias). It is only reachable behind
// RequireSession; the user identity comes exclusively from the Principal in
// the request context and never from query, headers, or body. The response
// contains only id and email.
func (h *Handler) Session(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")

	principal, ok := PrincipalFromContext(r.Context())
	if !ok {
		apierror.WriteError(w, r, apierror.UnauthenticatedError())
		return
	}
	if h == nil || h.service == nil {
		apierror.WriteError(w, r, apierror.InternalError(errors.New("auth handler service is not configured")))
		return
	}

	user, apiErr := h.service.SessionUser(r.Context(), principal.UserID)
	if apiErr != nil {
		apierror.WriteError(w, r, apiErr)
		return
	}
	httpapi.WriteSuccess(w, r, http.StatusOK, user)
}

// Logout handles POST /api/v1/auth/logout. It is only reachable behind
// RequireSession and revokes exactly the current session from the Principal by
// recording revoked_at, leaving other sessions untouched. On success it clears
// the session cookie with the same name, Path, and Domain as login and returns
// 204 No Content with an empty body.
func (h *Handler) Logout(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")

	principal, ok := PrincipalFromContext(r.Context())
	if !ok {
		apierror.WriteError(w, r, apierror.UnauthenticatedError())
		return
	}
	if h == nil || h.service == nil {
		apierror.WriteError(w, r, apierror.InternalError(errors.New("auth handler service is not configured")))
		return
	}

	if apiErr := h.service.Logout(r.Context(), principal.SessionID, principal.UserID); apiErr != nil {
		apierror.WriteError(w, r, apiErr)
		return
	}

	http.SetCookie(w, ClearSessionCookie(r, h.service.SessionConfig()))
	w.WriteHeader(http.StatusNoContent)
}
