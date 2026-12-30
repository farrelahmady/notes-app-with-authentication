package password

import (
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"testing"

	"golang.org/x/crypto/argon2"
)

func TestHashFormatAndParameters(t *testing.T) {
	const secret = "correct horse battery staple"
	encoded, err := Hash(secret)
	if err != nil {
		t.Fatalf("Hash() error = %v", err)
	}

	wantPrefix := "$argon2id$v=19$m=19456,t=2,p=1$"
	if !strings.HasPrefix(encoded, wantPrefix) {
		t.Fatalf("Hash() = %q, want prefix %q", encoded, wantPrefix)
	}
	if strings.Contains(encoded, secret) {
		t.Fatal("Hash() output contains the raw password")
	}

	parts := strings.Split(encoded, "$")
	if len(parts) != 6 {
		t.Fatalf("Hash() = %q, want 6 $-separated PHC fields", encoded)
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil {
		t.Fatalf("decode salt: %v", err)
	}
	if len(salt) != SaltLength {
		t.Fatalf("salt length = %d, want %d", len(salt), SaltLength)
	}
	key, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil {
		t.Fatalf("decode hash: %v", err)
	}
	if len(key) != KeyLength {
		t.Fatalf("hash length = %d, want %d", len(key), KeyLength)
	}
	if strings.Contains(parts[4], "=") || strings.Contains(parts[5], "=") {
		t.Fatalf("PHC fields must be unpadded base64: %q", encoded)
	}
}

func TestHashUsesUniqueSaltAndDiffersForSamePassword(t *testing.T) {
	const secret = "same-password"
	first, err := Hash(secret)
	if err != nil {
		t.Fatalf("first Hash() error = %v", err)
	}
	second, err := Hash(secret)
	if err != nil {
		t.Fatalf("second Hash() error = %v", err)
	}
	if first == second {
		t.Fatal("two hashes for the same password are identical")
	}

	firstSalt := strings.Split(first, "$")[4]
	secondSalt := strings.Split(second, "$")[4]
	if firstSalt == secondSalt {
		t.Fatal("two hashes for the same password share a salt")
	}

	firstKey := strings.Split(first, "$")[5]
	secondKey := strings.Split(second, "$")[5]
	if firstKey == secondKey {
		t.Fatal("two hashes for the same password share a digest")
	}
}

func TestVerifyCorrectAndIncorrectPassword(t *testing.T) {
	const secret = "correct horse battery staple"
	encoded, err := Hash(secret)
	if err != nil {
		t.Fatalf("Hash() error = %v", err)
	}

	ok, err := Verify(secret, encoded)
	if err != nil || !ok {
		t.Fatalf("Verify(correct) = (%v, %v), want (true, nil)", ok, err)
	}
	ok, err = Verify("wrong-password", encoded)
	if err != nil || ok {
		t.Fatalf("Verify(wrong) = (%v, %v), want (false, nil)", ok, err)
	}
}

func TestVerifyReadsParametersFromHash(t *testing.T) {
	const (
		secret      = "parameter-test"
		memory      = 8192
		iterations  = 1
		parallelism = 1
		keyLen      = 32
	)
	salt := []byte("0123456789abcdef")
	key := argon2.IDKey([]byte(secret), salt, iterations, memory, parallelism, keyLen)
	encoded := fmt.Sprintf(
		"$argon2id$v=19$m=%d,t=%d,p=%d$%s$%s",
		memory,
		iterations,
		parallelism,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(key),
	)

	ok, err := Verify(secret, encoded)
	if err != nil || !ok {
		t.Fatalf("Verify() with non-default params = (%v, %v), want (true, nil)", ok, err)
	}
	ok, err = Verify("wrong", encoded)
	if err != nil || ok {
		t.Fatalf("Verify(wrong) with non-default params = (%v, %v), want (false, nil)", ok, err)
	}
}

func TestVerifyRejectsMalformedHashesWithoutLeakingInput(t *testing.T) {
	cases := []struct {
		name  string
		value string
	}{
		{name: "empty", value: ""},
		{name: "plain text", value: "not-a-phc-hash"},
		{name: "wrong algorithm", value: "$argon2i$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA"},
		{name: "wrong version", value: "$argon2id$v=16$m=19456,t=2,p=1$c2FsdA$aGFzaA"},
		{name: "missing fields", value: "$argon2id$v=19$m=19456,t=2,p=1$c2FsdA"},
		{name: "bad salt encoding", value: "$argon2id$v=19$m=19456,t=2,p=1$!!!$aGFzaA"},
		{name: "zero memory", value: "$argon2id$v=19$m=0,t=2,p=1$c2FsdA$aGFzaA"},
		{name: "zero iterations", value: "$argon2id$v=19$m=19456,t=0,p=1$c2FsdA$aGFzaA"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ok, err := Verify("candidate-password", tc.value)
			if ok {
				t.Fatal("Verify() = true, want false")
			}
			if !errors.Is(err, ErrInvalidHash) {
				t.Fatalf("Verify() error = %v, want ErrInvalidHash", err)
			}
			if strings.Contains(err.Error(), tc.value) && tc.value != "" {
				t.Fatalf("error leaked supplied hash: %v", err)
			}
			if strings.Contains(err.Error(), "candidate-password") {
				t.Fatalf("error leaked candidate password: %v", err)
			}
		})
	}
}
