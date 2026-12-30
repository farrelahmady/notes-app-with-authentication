package auth

import (
	"context"
	"testing"
)

func TestPrincipalContextRoundTripAndMissing(t *testing.T) {
	if _, ok := PrincipalFromContext(context.Background()); ok {
		t.Fatal("PrincipalFromContext(background) ok = true, want false")
	}
	if _, ok := PrincipalFromContext(nil); ok {
		t.Fatal("PrincipalFromContext(nil) ok = true, want false")
	}

	principal := Principal{UserID: 42, SessionID: 99}
	ctx := WithPrincipal(context.Background(), principal)
	got, ok := PrincipalFromContext(ctx)
	if !ok {
		t.Fatal("PrincipalFromContext() ok = false, want true")
	}
	if got != principal {
		t.Fatalf("PrincipalFromContext() = %+v, want %+v", got, principal)
	}
}
