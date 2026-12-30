package auth

import (
	"net/http"
	"time"

	"peo.local/app/internal/config"
)

// SessionCookieName is the name of the HttpOnly session cookie. It is the
// single source shared by login, session middleware, and logout.
const SessionCookieName = "session"

const (
	sessionCookiePath   = "/"
	sessionCookieDomain = ""
)

func newSessionCookie(token string, expiresAt time.Time, cfg config.SessionConfig) *http.Cookie {
	maxAge := int(cfg.TTL / time.Second)
	if maxAge < 0 {
		maxAge = 0
	}
	return &http.Cookie{
		Name:     SessionCookieName,
		Value:    token,
		Path:     sessionCookiePath,
		Domain:   sessionCookieDomain,
		Expires:  expiresAt.UTC(),
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
	}
}

// ClearSessionCookie returns an expired session cookie that removes the cookie
// issued by login. It keeps the same Name, Path, and Domain as the login
// cookie, sends an empty value with MaxAge=-1 (rendered as Max-Age=0) and a
// past Expires time, and preserves HttpOnly and SameSite=Lax. Secure is set
// when session configuration requires it or the request itself is HTTPS.
func ClearSessionCookie(r *http.Request, cfg config.SessionConfig) *http.Cookie {
	secure := cfg.CookieSecure || (r != nil && r.TLS != nil)
	return &http.Cookie{
		Name:     SessionCookieName,
		Value:    "",
		Path:     sessionCookiePath,
		Domain:   sessionCookieDomain,
		Expires:  time.Unix(0, 0).UTC(),
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
	}
}
