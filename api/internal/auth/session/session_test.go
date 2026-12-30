package session

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"strings"
	"testing"
	"time"
)

func TestGenerateTokenIsOpaqueBase64URLOf32RandomBytes(t *testing.T) {
	first, err := GenerateToken()
	if err != nil {
		t.Fatalf("GenerateToken() error = %v", err)
	}
	second, err := GenerateToken()
	if err != nil {
		t.Fatalf("GenerateToken() error = %v", err)
	}

	if first == second {
		t.Fatal("GenerateToken() returned identical tokens")
	}
	for _, token := range []string{first, second} {
		if strings.ContainsAny(token, "+/=") {
			t.Fatalf("token %q is not unpadded base64url", token)
		}
		raw, err := base64.RawURLEncoding.DecodeString(token)
		if err != nil {
			t.Fatalf("decode token %q: %v", token, err)
		}
		if len(raw) != TokenBytes {
			t.Fatalf("decoded token length = %d, want %d", len(raw), TokenBytes)
		}
		if len(raw)*8 < 256 {
			t.Fatalf("token entropy = %d bits, want at least 256", len(raw)*8)
		}
	}
}

func TestHashTokenProduces32ByteSHA256Digest(t *testing.T) {
	const token = "abc"
	digest := HashToken(token)
	if len(digest) != sha256.Size || sha256.Size != 32 {
		t.Fatalf("digest length = %d, want 32", len(digest))
	}
	want, _ := hex.DecodeString("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
	if string(digest[:]) != string(want) {
		t.Fatalf("HashToken(%q) = %x, want %x", token, digest, want)
	}

	other := HashToken("different-token")
	if digest == other {
		t.Fatal("different tokens produced the same digest")
	}
}

func TestExpiresAtUsesUTCDerivedFromTTL(t *testing.T) {
	zone := time.FixedZone("UTC+7", 7*60*60)
	now := time.Date(2026, 1, 2, 10, 0, 0, 0, zone)
	ttl := 168 * time.Hour

	got := ExpiresAt(now, ttl)
	if got.Location() != time.UTC {
		t.Fatalf("ExpiresAt() location = %v, want UTC", got.Location())
	}
	if !got.Equal(now.Add(ttl)) {
		t.Fatalf("ExpiresAt() = %v, want %v", got, now.Add(ttl))
	}
	if !got.After(now) {
		t.Fatalf("ExpiresAt() = %v, want future time after %v", got, now)
	}
}
