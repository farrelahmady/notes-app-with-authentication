package auth

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"peo.local/app/internal/httpapi"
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
		name     string
		value    string
		wantCode string
	}{
		{name: "empty", value: "", wantCode: httpapi.DetailCodeRequired},
		{name: "blank", value: "   \t\n", wantCode: httpapi.DetailCodeRequired},
		{name: "missing at", value: "user.example.com", wantCode: httpapi.DetailCodeInvalidEmail},
		{name: "missing local", value: "@example.com", wantCode: httpapi.DetailCodeInvalidEmail},
		{name: "missing domain", value: "user@", wantCode: httpapi.DetailCodeInvalidEmail},
		{name: "missing tld", value: "user@example", wantCode: httpapi.DetailCodeInvalidEmail},
		{name: "space inside", value: "user @example.com", wantCode: httpapi.DetailCodeInvalidEmail},
		{name: "double dot", value: "us..er@example.com", wantCode: httpapi.DetailCodeInvalidEmail},
		{name: "non ascii", value: "üser@example.com", wantCode: httpapi.DetailCodeInvalidEmail},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := ValidateEmail(tc.value)
			if err == nil {
				t.Fatalf("ValidateEmail(%q) = nil, want %q", tc.value, tc.wantCode)
			}
			if err.Status != http.StatusBadRequest || err.Code != httpapi.CodeValidationError {
				t.Fatalf("unexpected APIError: %+v", err)
			}
			if len(err.Details) != 1 {
				t.Fatalf("details = %#v, want 1 entry", err.Details)
			}
			detail := err.Details[0]
			if detail.Field != FieldEmail || detail.Code != tc.wantCode {
				t.Fatalf("detail = %+v, want email/%s", detail, tc.wantCode)
			}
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
		name     string
		value    string
		wantCode string
	}{
		{name: "empty", value: "", wantCode: httpapi.DetailCodeRequired},
		{name: "seven chars rejected", value: "1234567", wantCode: httpapi.DetailCodeMinLength},
		{name: "eight chars accepted", value: "12345678", wantCode: ""},
		{name: "seven unicode runes rejected", value: strings.Repeat("é", 7), wantCode: httpapi.DetailCodeMinLength},
		{name: "eight unicode runes accepted", value: strings.Repeat("é", 8), wantCode: ""},
		{name: "1024 unicode runes accepted", value: strings.Repeat("é", MaxPasswordRunes), wantCode: ""},
		{name: "1025 unicode runes rejected", value: strings.Repeat("é", MaxPasswordRunes+1), wantCode: httpapi.DetailCodeMaxLength},
		{name: "4096 bytes accepted", value: strings.Repeat("😀", MaxPasswordBytes/4), wantCode: ""},
		{name: "above 4096 bytes rejected", value: strings.Repeat("😀", MaxPasswordBytes/4+1), wantCode: httpapi.DetailCodeMaxLength},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := ValidatePassword(tc.value)
			if tc.wantCode == "" {
				if err != nil {
					t.Fatalf("ValidatePassword() = %v, want nil", err)
				}
				return
			}
			if err == nil || len(err.Details) != 1 {
				t.Fatalf("ValidatePassword() = %+v, want detail %q", err, tc.wantCode)
			}
			detail := err.Details[0]
			if detail.Field != FieldPassword || detail.Code != tc.wantCode {
				t.Fatalf("detail = %+v, want password/%s", detail, tc.wantCode)
			}
		})
	}
}

func TestValidatePasswordDoesNotTrim(t *testing.T) {
	// Leading/trailing spaces count toward the minimum and are preserved.
	if err := ValidatePassword("  abcde  "); err != nil {
		t.Fatalf("9-rune padded password = %v, want nil", err)
	}
	if err := ValidatePassword(" abcde "); err == nil || err.Details[0].Code != httpapi.DetailCodeMinLength {
		t.Fatalf("7-rune padded password = %+v, want min_length", err)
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
	if err.Status != http.StatusBadRequest || err.Code != httpapi.CodeValidationError {
		t.Fatalf("unexpected APIError: %+v", err)
	}
	if len(err.Details) != 2 {
		t.Fatalf("details = %#v, want 2 entries", err.Details)
	}
	want := []struct {
		field string
		code  string
	}{
		{field: FieldEmail, code: httpapi.DetailCodeInvalidEmail},
		{field: FieldPassword, code: httpapi.DetailCodeMinLength},
	}
	for i, w := range want {
		if err.Details[i].Field != w.field || err.Details[i].Code != w.code {
			t.Fatalf("details[%d] = %+v, want %s/%s", i, err.Details[i], w.field, w.code)
		}
	}
}

func TestValidationErrorsNeverEchoCredentials(t *testing.T) {
	const email = "secret-user@invalid"
	const password = "secret-pw"

	_, err := ValidateCredentials(email, password)
	if err == nil {
		t.Fatal("ValidateCredentials() = nil, want validation error")
	}
	encoded, marshalErr := json.Marshal(err)
	if marshalErr != nil {
		t.Fatalf("marshal APIError: %v", marshalErr)
	}
	serialized := string(encoded)
	for _, secret := range []string{email, password} {
		if strings.Contains(serialized, secret) {
			t.Fatalf("validation error echoed %q: %s", secret, serialized)
		}
	}
}
