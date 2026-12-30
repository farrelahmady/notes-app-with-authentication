package auth

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"peo.local/app/internal/apierror"
)

func TestNormalizeEmailTrimsAndLowercases(t *testing.T) {
	cases := []struct {
		raw  string
		want string
	}{
		{raw: "  User.Name+Tag@Example.COM \t\n", want: "user.name+tag@example.com"},
		{raw: "user@example.com", want: "user@example.com"},
		{raw: "   ", want: ""},
		{raw: "", want: ""},
	}
	for _, tc := range cases {
		if got := NormalizeEmail(tc.raw); got != tc.want {
			t.Fatalf("NormalizeEmail(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}
}

func TestValidateEmailAcceptsAndNormalizesValidAddress(t *testing.T) {
	got, err := ValidateEmail("  User.Name+Tag@Example.COM  ")
	if err != nil {
		t.Fatalf("ValidateEmail() error = %v, want nil", err)
	}
	if got != "user.name+tag@example.com" {
		t.Fatalf("ValidateEmail() = %q, want normalized address", got)
	}
}

func TestValidateEmailRejectsEmptyInvalidAndOverlong(t *testing.T) {
	cases := []struct {
		name        string
		value       string
		wantMessage string
	}{
		{name: "empty", value: "", wantMessage: messageEmailRequired},
		{name: "blank", value: "   \t\n", wantMessage: messageEmailRequired},
		{name: "missing at", value: "user.example.com", wantMessage: messageEmailInvalid},
		{name: "missing local", value: "@example.com", wantMessage: messageEmailInvalid},
		{name: "missing domain", value: "user@", wantMessage: messageEmailInvalid},
		{name: "missing tld", value: "user@example", wantMessage: messageEmailInvalid},
		{name: "space inside", value: "user @example.com", wantMessage: messageEmailInvalid},
		{name: "double dot", value: "us..er@example.com", wantMessage: messageEmailInvalid},
		{name: "non ascii", value: "üser@example.com", wantMessage: messageEmailInvalid},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := ValidateEmail(tc.value)
			if err == nil {
				t.Fatalf("ValidateEmail(%q) = nil, want validation error", tc.value)
			}
			assertAuthValidationError(t, err, FieldEmail, tc.wantMessage)
		})
	}
}

func TestValidateEmailLengthIsMeasuredInBytes(t *testing.T) {
	// 64-byte local part + "@" + 189-byte domain = 254 bytes.
	valid := strings.Repeat("a", 64) + "@" +
		strings.Repeat("b", 63) + "." + strings.Repeat("c", 63) + "." + strings.Repeat("d", 61)
	if len(valid) != MaxEmailBytes {
		t.Fatalf("test fixture length = %d, want %d", len(valid), MaxEmailBytes)
	}
	if _, err := ValidateEmail(valid); err != nil {
		t.Fatalf("254-byte email = %v, want nil", err)
	}

	// 255 bytes is one byte over the maximum and must be rejected.
	overlong := strings.Repeat("a", 64) + "@" +
		strings.Repeat("b", 63) + "." + strings.Repeat("c", 63) + "." + strings.Repeat("d", 62)
	if len(overlong) != MaxEmailBytes+1 {
		t.Fatalf("test fixture length = %d, want %d", len(overlong), MaxEmailBytes+1)
	}
	if _, err := ValidateEmail(overlong); err == nil {
		t.Fatal("255-byte email = nil, want validation error")
	}
}

func TestValidatePasswordLengthBoundaries(t *testing.T) {
	cases := []struct {
		name        string
		value       string
		wantMessage string
	}{
		{name: "empty", value: "", wantMessage: messagePasswordRequired},
		{name: "seven chars rejected", value: "1234567", wantMessage: messagePasswordTooShort},
		{name: "eight chars accepted", value: "12345678", wantMessage: ""},
		{name: "seven unicode runes rejected", value: strings.Repeat("é", 7), wantMessage: messagePasswordTooShort},
		{name: "eight unicode runes accepted", value: strings.Repeat("é", 8), wantMessage: ""},
		{name: "1024 unicode runes accepted", value: strings.Repeat("é", MaxPasswordRunes), wantMessage: ""},
		{name: "1025 unicode runes rejected", value: strings.Repeat("é", MaxPasswordRunes+1), wantMessage: messagePasswordTooLong},
		{name: "4096 bytes accepted", value: strings.Repeat("😀", MaxPasswordBytes/4), wantMessage: ""},
		{name: "above 4096 bytes rejected", value: strings.Repeat("😀", MaxPasswordBytes/4+1), wantMessage: messagePasswordTooLong},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := ValidatePassword(tc.value)
			if tc.wantMessage == "" {
				if err != nil {
					t.Fatalf("ValidatePassword() = %v, want nil", err)
				}
				return
			}
			if err == nil {
				t.Fatalf("ValidatePassword() = nil, want %q", tc.wantMessage)
			}
			assertAuthValidationError(t, err, FieldPassword, tc.wantMessage)
		})
	}
}

func TestValidatePasswordDoesNotTrim(t *testing.T) {
	// Leading/trailing spaces count toward the minimum and are preserved.
	if err := ValidatePassword("  abcde  "); err != nil {
		t.Fatalf("9-rune padded password = %v, want nil", err)
	}
	if err := ValidatePassword(" abcde "); err == nil || err.Envelope.Error.Details[FieldPassword] != messagePasswordTooShort {
		t.Fatalf("7-rune padded password = %+v, want %s", err, messagePasswordTooShort)
	}
	if err := ValidatePassword("1234567 "); err != nil {
		t.Fatalf("8-rune password with trailing space = %v, want nil", err)
	}
	if err := ValidatePassword(" 1234567"); err != nil {
		t.Fatalf("8-rune password with leading space = %v, want nil", err)
	}
}

func TestValidateCredentialsCombinesFieldDetails(t *testing.T) {
	normalized, err := ValidateCredentials("  User@Example.COM ", "s3cret-password")
	if err != nil {
		t.Fatalf("ValidateCredentials() = %v, want nil", err)
	}
	if normalized != "user@example.com" {
		t.Fatalf("normalized email = %q, want user@example.com", normalized)
	}

	_, err = ValidateCredentials("not-an-email", "short")
	if err == nil {
		t.Fatal("ValidateCredentials() = nil, want validation error")
	}
	if err.Status != http.StatusBadRequest || err.Envelope.Error.Code != apierror.CodeValidationError {
		t.Fatalf("unexpected APIError: %+v", err)
	}
	if err.Envelope.Error.Message != apierror.MessageValidationError {
		t.Fatalf("message = %q, want %q", err.Envelope.Error.Message, apierror.MessageValidationError)
	}
	details := err.Envelope.Error.Details
	if len(details) != 2 {
		t.Fatalf("details = %#v, want 2 entries", details)
	}
	if details[FieldEmail] != messageEmailInvalid || details[FieldPassword] != messagePasswordTooShort {
		t.Fatalf("details = %#v, want email=%q password=%q", details, messageEmailInvalid, messagePasswordTooShort)
	}
}

func TestValidationErrorsNeverEchoCredentials(t *testing.T) {
	const email = "secret-user@invalid"
	const password = "secret-pw"

	_, err := ValidateCredentials(email, password)
	if err == nil {
		t.Fatal("ValidateCredentials() = nil, want validation error")
	}
	encoded, marshalErr := json.Marshal(err.Envelope)
	if marshalErr != nil {
		t.Fatalf("marshal APIError envelope: %v", marshalErr)
	}
	serialized := string(encoded)
	for _, secret := range []string{email, password} {
		if strings.Contains(serialized, secret) {
			t.Fatalf("validation error echoed %q: %s", secret, serialized)
		}
	}
}

func assertAuthValidationError(t *testing.T, err *apierror.APIError, field, wantMessage string) {
	t.Helper()
	if err.Status != http.StatusBadRequest || err.Envelope.Error.Code != apierror.CodeValidationError {
		t.Fatalf("unexpected APIError: %+v", err)
	}
	if err.Envelope.Error.Message != apierror.MessageValidationError {
		t.Fatalf("message = %q, want %q", err.Envelope.Error.Message, apierror.MessageValidationError)
	}
	if len(err.Envelope.Error.Details) != 1 {
		t.Fatalf("details = %#v, want 1 entry", err.Envelope.Error.Details)
	}
	if got := err.Envelope.Error.Details[field]; got != wantMessage {
		t.Fatalf("details[%q] = %q, want %q", field, got, wantMessage)
	}
}
