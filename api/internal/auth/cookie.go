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

// sessionCookie is the single builder for issued and cleared session cookies.
// Path, Domain, HttpOnly, and SameSite=Lax are intentionally fixed here so
// login, middleware, and logout can never drift from the cookie contract.
func sessionCookie(value string, expiresAt time.Time, maxAge int, secure bool) *http.Cookie {
	return &http.Cookie{
		Name:     SessionCookieName,
		Value:    value,
		Path:     sessionCookiePath,
		Domain:   sessionCookieDomain,
		Expires:  expiresAt.UTC(),
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
	}
}

func newSessionCookie(token string, expiresAt time.Time, cfg config.SessionConfig) *http.Cookie {
	maxAge := int(cfg.TTL / time.Second)
	if maxAge < 0 {
		maxAge = 0
	}
	return sessionCookie(token, expiresAt, maxAge, cfg.CookieSecure)
}

// ClearSessionCookie returns an expired session cookie that removes the cookie
// issued by login. It keeps the same Name, Path, and Domain as the login
// cookie, sends an empty value with MaxAge=-1 (rendered as Max-Age=0) and a
// past Expires time, and preserves HttpOnly and SameSite=Lax. Secure is set
// when session configuration requires it or the request itself is HTTPS.
func ClearSessionCookie(r *http.Request, cfg config.SessionConfig) *http.Cookie {
	secure := cfg.CookieSecure || (r != nil && r.TLS != nil)
	return sessionCookie("", time.Unix(0, 0), -1, secure)
}
