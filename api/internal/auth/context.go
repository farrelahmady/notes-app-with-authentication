package auth

import "context"

// Principal is the authenticated identity established by session middleware.
// It intentionally carries only server-side identifiers and never the raw
// session token or its hash.
type Principal struct {
	UserID    int64
	SessionID int64
}

type principalContextKey struct{}

// WithPrincipal returns a copy of ctx carrying principal under a typed,
// unexported key.
func WithPrincipal(ctx context.Context, principal Principal) context.Context {
	return context.WithValue(ctx, principalContextKey{}, principal)
}

// PrincipalFromContext extracts the authenticated Principal from ctx. It
// returns false when the context carries no principal.
func PrincipalFromContext(ctx context.Context) (Principal, bool) {
	if ctx == nil {
		return Principal{}, false
	}
	principal, ok := ctx.Value(principalContextKey{}).(Principal)
	if !ok {
		return Principal{}, false
	}
	return principal, true
}
