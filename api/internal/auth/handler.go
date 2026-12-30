package auth

import (
	"errors"
	"net/http"
	"time"

	"peo.local/app/internal/config"
	"peo.local/app/internal/httpapi"
)

// SessionCookieName is the name of the HttpOnly session cookie.
const SessionCookieName = "session"

// UserPublic is the only user shape ever returned by auth endpoints.
type UserPublic struct {
	ID    string `json:"id"`
	Email string `json:"email"`
}

// Handler exposes HTTP authentication endpoints.
type Handler struct {
	service *Service
}

// NewHandler returns an auth HTTP handler using service.
func NewHandler(service *Service) *Handler {
	return &Handler{service: service}
}

// Register handles POST /api/v1/auth/register. It accepts a strict JSON body,
// returns 201 with only the public user data on success, never sets a session
// cookie, and marks every response as non-cacheable.
func (h *Handler) Register(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")

	request, decodeErr := DecodeCredentialsRequest(r)
	if decodeErr != nil {
		httpapi.WriteError(w, r, decodeErr)
		return
	}
	if h == nil || h.service == nil {
		httpapi.WriteError(w, r, httpapi.Internal(errors.New("auth handler service is not configured")))
		return
	}

	result, registerErr := h.service.Register(r.Context(), request.Email, request.Password)
	if registerErr != nil {
		httpapi.WriteError(w, r, registerErr)
		return
	}

	httpapi.WriteSuccess(w, r, http.StatusCreated, UserPublic{
		ID:    result.ID,
		Email: result.Email,
	})
}

// Login handles POST /api/v1/auth/login. It accepts the same strict JSON body
// as registration, returns 200 with only the public user data on success, and
// sets the session cookie only after the session row has been persisted. The
// raw session token is never written to the response body.
func (h *Handler) Login(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")

	request, decodeErr := DecodeCredentialsRequest(r)
	if decodeErr != nil {
		httpapi.WriteError(w, r, decodeErr)
		return
	}
	if h == nil || h.service == nil {
		httpapi.WriteError(w, r, httpapi.Internal(errors.New("auth handler service is not configured")))
		return
	}

	result, loginErr := h.service.Login(r.Context(), request.Email, request.Password)
	if loginErr != nil {
		httpapi.WriteError(w, r, loginErr)
		return
	}

	http.SetCookie(w, newSessionCookie(result.Token, result.ExpiresAt, h.service.SessionConfig()))
	httpapi.WriteSuccess(w, r, http.StatusOK, UserPublic{
		ID:    result.ID,
		Email: result.Email,
	})
}

func newSessionCookie(token string, expiresAt time.Time, cfg config.SessionConfig) *http.Cookie {
	maxAge := int(cfg.TTL / time.Second)
	if maxAge < 0 {
		maxAge = 0
	}
	return &http.Cookie{
		Name:     SessionCookieName,
		Value:    token,
		Path:     "/",
		Expires:  expiresAt.UTC(),
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
	}
}
