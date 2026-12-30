package auth

import (
	"errors"
	"net/http"
	"time"

	"peo.local/app/internal/apierror"
	"peo.local/app/internal/auth/session"
	"peo.local/app/internal/store"
)

// MaxSessionTokenLength bounds cookie values accepted by RequireSession before
// hashing and database lookup. Generated opaque tokens are far shorter.
const MaxSessionTokenLength = 512

// RequireSession wraps a protected route with opaque server-side session
// validation. Missing, empty, oversized, malformed, unknown, revoked, and
// expired sessions all produce the same generic 401 UNAUTHENTICATED response
// and never call next. Database failures are passed to the global error handler
// as 500 INTERNAL_ERROR. Valid sessions expose Principal{UserID, SessionID} in
// the request context; the raw token is never stored there or logged.
func RequireSession(sessions ActiveSessionRepository) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "no-store")
			token, ok := sessionTokenFromRequest(r)
			if !ok {
				apierror.WriteError(w, r, apierror.UnauthenticatedError())
				return
			}
			if sessions == nil {
				apierror.WriteError(w, r, apierror.InternalError(errors.New("session repository is not configured")))
				return
			}

			active, err := sessions.FindActiveByTokenHash(
				r.Context(),
				session.HashToken(token),
				time.Now().UTC(),
			)
			if err != nil {
				if errors.Is(err, store.ErrSessionNotFound) {
					apierror.WriteError(w, r, apierror.UnauthenticatedError())
					return
				}
				apierror.WriteError(w, r, apierror.InternalError(err))
				return
			}

			principal := Principal{
				UserID:    active.UserID,
				SessionID: active.ID,
			}
			ctx := WithPrincipal(r.Context(), principal)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

func sessionTokenFromRequest(r *http.Request) (string, bool) {
	if r == nil {
		return "", false
	}
	cookie, err := r.Cookie(SessionCookieName)
	if err != nil || cookie == nil {
		return "", false
	}
	if cookie.Value == "" || len(cookie.Value) > MaxSessionTokenLength {
		return "", false
	}
	return cookie.Value, true
}
