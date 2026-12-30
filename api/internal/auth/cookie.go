package auth

import (
	"net/http"
	"time"

	"peo.local/app/internal/config"
)

// SessionCookieName is the name of the HttpOnly session cookie. It is the
// single source shared by login, session middleware, and logout.
const SessionCookieName = "session"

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
