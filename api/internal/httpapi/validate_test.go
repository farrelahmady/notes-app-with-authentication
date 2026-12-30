package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func emailRule(value string) FieldRule {
	return FieldRule{
		Field:    "email",
		Value:    value,
		Required: true,
		Trim:     true,
		Format:   FormatEmail,
		MaxRunes: 254,
	}
}

func passwordRule(value string) FieldRule {
	return FieldRule{
		Field:    "password",
		Value:    value,
		Required: true,
		Trim:     false,
		MinRunes: 8,
	}
}

func titleRule(value string) FieldRule {
	return FieldRule{
		Field:    "title",
		Value:    value,
		Required: true,
		Trim:     true,
		MaxRunes: 200,
	}
}

func contentRule(value string) FieldRule {
	return FieldRule{
		Field:    "content",
		Value:    value,
		Required: true,
		Trim:     true,
	}
}

func TestValidateReturnsNilForValidInput(t *testing.T) {
	err := Validate([]FieldRule{
		emailRule("  user@example.com  "),
		passwordRule("s3cret-password"),
		titleRule("  My title  "),
		contentRule("  Some content  "),
	})
	if err != nil {
		t.Fatalf("Validate() = %v, want nil", err)
	}
}

func TestValidateEmailRules(t *testing.T) {
	cases := []struct {
		name     string
		value    string
		wantCode string
	}{
		{name: "required empty", value: "", wantCode: DetailCodeRequired},
		{name: "required blank", value: "   ", wantCode: DetailCodeRequired},
		{name: "missing at", value: "user.example.com", wantCode: DetailCodeInvalidEmail},
		{name: "missing local", value: "@example.com", wantCode: DetailCodeInvalidEmail},
		{name: "missing domain", value: "user@", wantCode: DetailCodeInvalidEmail},
		{name: "missing tld", value: "user@example", wantCode: DetailCodeInvalidEmail},
		{name: "spaces inside", value: "user @example.com", wantCode: DetailCodeInvalidEmail},
		{name: "double dot local", value: "us..er@example.com", wantCode: DetailCodeInvalidEmail},
		{name: "valid trimmed", value: "  user.name+tag@example.co.id  ", wantCode: ""},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := Validate([]FieldRule{emailRule(tc.value)})
			if tc.wantCode == "" {
				if err != nil {
					t.Fatalf("Validate() = %v, want nil", err)
				}
				return
			}
			if err == nil {
				t.Fatalf("Validate() = nil, want detail %q", tc.wantCode)
			}
			if err.Status != http.StatusBadRequest || err.Code != CodeValidationError || err.Message != MessageValidationError {
				t.Fatalf("unexpected APIError: %+v", err)
			}
			if len(err.Details) != 1 {
				t.Fatalf("details = %#v, want 1 entry", err.Details)
			}
			detail := err.Details[0]
			if detail.Field != "email" || detail.Code != tc.wantCode || detail.Message == "" {
				t.Fatalf("unexpected detail: %+v", detail)
			}
		})
	}
}

func TestValidateEmailLengthBounds(t *testing.T) {
	local := strings.Repeat("a", 65)
	domain := "example.com"
	tooLong := local + "@" + domain
	err := Validate([]FieldRule{emailRule(tooLong)})
	if err == nil || len(err.Details) != 1 || err.Details[0].Code != DetailCodeInvalidEmail {
		t.Fatalf("overlong local part = %+v, want invalid_email", err)
	}

	// A long but valid address within the configured max runes.
	validLocal := strings.Repeat("a", 60)
	valid := validLocal + "@" + domain
	if err := Validate([]FieldRule{emailRule(valid)}); err != nil {
		t.Fatalf("valid long email = %v, want nil", err)
	}

	maxErr := Validate([]FieldRule{{
		Field:    "email",
		Value:    "user@example.com",
		Required: true,
		Trim:     true,
		Format:   FormatEmail,
		MaxRunes: 10,
	}})
	if maxErr == nil || len(maxErr.Details) != 1 || maxErr.Details[0].Code != DetailCodeMaxLength {
		t.Fatalf("email max runes = %+v, want max_length", maxErr)
	}
}

func TestValidatePasswordRules(t *testing.T) {
	cases := []struct {
		name     string
		value    string
		wantCode string
	}{
		{name: "required empty", value: "", wantCode: DetailCodeRequired},
		{name: "too short", value: "1234567", wantCode: DetailCodeMinLength},
		{name: "exactly eight pass", value: "12345678", wantCode: ""},
		{name: "no trim counts spaces", value: "1234567 ", wantCode: ""},
		{name: "unicode eight runes pass", value: "éééééééé", wantCode: ""},
		{name: "unicode seven runes fail despite bytes", value: "ééééééé", wantCode: DetailCodeMinLength},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := Validate([]FieldRule{passwordRule(tc.value)})
			if tc.wantCode == "" {
				if err != nil {
					t.Fatalf("Validate() = %v, want nil", err)
				}
				return
			}
			if err == nil || len(err.Details) != 1 {
				t.Fatalf("Validate() = %+v, want 1 detail %q", err, tc.wantCode)
			}
			detail := err.Details[0]
			if detail.Field != "password" || detail.Code != tc.wantCode {
				t.Fatalf("unexpected detail: %+v", detail)
			}
		})
	}
}

func TestValidatePasswordIsNotTrimmed(t *testing.T) {
	// Without trimming, leading/trailing spaces count toward the 8 runes.
	if err := Validate([]FieldRule{passwordRule("  abcde  ")}); err != nil {
		t.Fatalf("password with padded spaces (9 raw runes) = %v, want nil", err)
	}
	// Seven raw runes fail even though the content has no trimming applied.
	err := Validate([]FieldRule{passwordRule(" abcde ")})
	if err == nil || len(err.Details) != 1 || err.Details[0].Code != DetailCodeMinLength {
		t.Fatalf("password with 7 raw runes = %+v, want min_length", err)
	}
}

func TestValidateTitleAndContentRequiredNonBlank(t *testing.T) {
	titleErr := Validate([]FieldRule{titleRule("   ")})
	if titleErr == nil || len(titleErr.Details) != 1 || titleErr.Details[0].Field != "title" || titleErr.Details[0].Code != DetailCodeRequired {
		t.Fatalf("blank title = %+v, want required detail", titleErr)
	}

	contentErr := Validate([]FieldRule{contentRule("\t\n ")})
	if contentErr == nil || len(contentErr.Details) != 1 || contentErr.Details[0].Field != "content" || contentErr.Details[0].Code != DetailCodeRequired {
		t.Fatalf("blank content = %+v, want required detail", contentErr)
	}

	if err := Validate([]FieldRule{titleRule("  valid  "), contentRule("  body  ")}); err != nil {
		t.Fatalf("valid title/content = %v, want nil", err)
	}

	maxErr := Validate([]FieldRule{titleRule(strings.Repeat("é", 201))})
	if maxErr == nil || len(maxErr.Details) != 1 || maxErr.Details[0].Code != DetailCodeMaxLength {
		t.Fatalf("overlong unicode title = %+v, want max_length", maxErr)
	}
	if err := Validate([]FieldRule{titleRule(strings.Repeat("é", 200))}); err != nil {
		t.Fatalf("200-rune unicode title = %v, want nil", err)
	}
}

func TestValidateMultiFieldOrderingAndOneDetailPerField(t *testing.T) {
	err := Validate([]FieldRule{
		emailRule("not-an-email"),
		passwordRule("short"),
		titleRule("   "),
		{
			Field:    "nickname",
			Value:    "ab",
			Required: true,
			MinRunes: 3,
			MaxRunes: 1, // min failure must be reported first; one detail per field
		},
		contentRule("ok"),
	})
	if err == nil {
		t.Fatal("Validate() = nil, want validation error")
	}
	if err.Status != http.StatusBadRequest || err.Code != CodeValidationError || err.Message != MessageValidationError {
		t.Fatalf("unexpected APIError: %+v", err)
	}

	want := []struct {
		field string
		code  string
	}{
		{"email", DetailCodeInvalidEmail},
		{"password", DetailCodeMinLength},
		{"title", DetailCodeRequired},
		{"nickname", DetailCodeMinLength},
	}
	if len(err.Details) != len(want) {
		t.Fatalf("details = %#v, want %d entries", err.Details, len(want))
	}
	for i, w := range want {
		got := err.Details[i]
		if got.Field != w.field || got.Code != w.code || got.Message == "" {
			t.Fatalf("details[%d] = %+v, want field=%q code=%q", i, got, w.field, w.code)
		}
	}

	// Required is checked before format and min length.
	requiredFirst := Validate([]FieldRule{{
		Field:    "email",
		Value:    "   ",
		Required: true,
		Trim:     true,
		Format:   FormatEmail,
		MinRunes: 10,
		MaxRunes: 20,
	}})
	if requiredFirst == nil || len(requiredFirst.Details) != 1 || requiredFirst.Details[0].Code != DetailCodeRequired {
		t.Fatalf("required precedence = %+v, want required", requiredFirst)
	}

	// Format is checked before min length.
	formatFirst := Validate([]FieldRule{{
		Field:    "email",
		Value:    "x",
		Required: true,
		Format:   FormatEmail,
		MinRunes: 10,
	}})
	if formatFirst == nil || len(formatFirst.Details) != 1 || formatFirst.Details[0].Code != DetailCodeInvalidEmail {
		t.Fatalf("format precedence = %+v, want invalid_email", formatFirst)
	}
}

func TestValidateDoesNotEchoInputValues(t *testing.T) {
	secretEmail := "user-secret-value"
	secretPassword := "p@ss-short"
	err := Validate([]FieldRule{
		emailRule(secretEmail),
		passwordRule(secretPassword),
	})
	if err == nil {
		t.Fatal("Validate() = nil, want validation error")
	}
	encoded, marshalErr := json.Marshal(err.Details)
	if marshalErr != nil {
		t.Fatalf("marshal details: %v", marshalErr)
	}
	serialized := string(encoded)
	for _, secret := range []string{secretEmail, secretPassword} {
		if strings.Contains(serialized, secret) {
			t.Fatalf("details echoed input %q: %s", secret, serialized)
		}
	}
}

func TestValidateIntegratesWithWriteError(t *testing.T) {
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		apiErr := Validate([]FieldRule{
			emailRule("not-an-email"),
			passwordRule("pw-sec"),
			titleRule("   "),
			contentRule("  my-secret-body  "),
		})
		WriteError(w, r, apiErr)
	})

	req := httptest.NewRequest(http.MethodPost, "/api/v1/notes", nil)
	req = req.WithContext(WithRequestID(req.Context(), fixedTestRequestID))
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	if got := rec.Header().Get(RequestIDHeader); got != fixedTestRequestID {
		t.Fatalf("X-Request-ID = %q, want %q", got, fixedTestRequestID)
	}

	decoded := decodeEnvelope(t, rec.Body.Bytes())
	if decoded.Error["code"] != CodeValidationError {
		t.Fatalf("error.code = %v, want %q", decoded.Error["code"], CodeValidationError)
	}
	if decoded.Error["message"] != MessageValidationError {
		t.Fatalf("error.message = %v, want %q", decoded.Error["message"], MessageValidationError)
	}
	if decoded.Error["requestId"] != fixedTestRequestID {
		t.Fatalf("error.requestId = %v, want %q", decoded.Error["requestId"], fixedTestRequestID)
	}
	list, ok := decoded.Error["details"].([]any)
	if !ok || len(list) != 3 {
		t.Fatalf("details = %#v, want 3 entries", decoded.Error["details"])
	}
	want := []struct {
		field string
		code  string
	}{
		{"email", DetailCodeInvalidEmail},
		{"password", DetailCodeMinLength},
		{"title", DetailCodeRequired},
	}
	for i, w := range want {
		entry, ok := list[i].(map[string]any)
		if !ok {
			t.Fatalf("details[%d] = %#v, want object", i, list[i])
		}
		if entry["field"] != w.field || entry["code"] != w.code {
			t.Fatalf("details[%d] = %#v, want field=%q code=%q", i, entry, w.field, w.code)
		}
	}
	body := rec.Body.String()
	for _, leaked := range []string{"not-an-email", "pw-sec", "my-secret-body"} {
		if strings.Contains(body, leaked) {
			t.Fatalf("400 response echoed input value %q: %s", leaked, body)
		}
	}
}
