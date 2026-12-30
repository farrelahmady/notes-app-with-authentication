package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"peo.local/app/internal/apierror"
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
		name        string
		value       string
		wantMessage string
	}{
		{name: "required empty", value: "", wantMessage: messageFieldRequired},
		{name: "required blank", value: "   ", wantMessage: messageFieldRequired},
		{name: "missing at", value: "user.example.com", wantMessage: messageEmailInvalid},
		{name: "missing local", value: "@example.com", wantMessage: messageEmailInvalid},
		{name: "missing domain", value: "user@", wantMessage: messageEmailInvalid},
		{name: "missing tld", value: "user@example", wantMessage: messageEmailInvalid},
		{name: "spaces inside", value: "user @example.com", wantMessage: messageEmailInvalid},
		{name: "double dot local", value: "us..er@example.com", wantMessage: messageEmailInvalid},
		{name: "valid trimmed", value: "  user.name+tag@example.co.id  ", wantMessage: ""},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := Validate([]FieldRule{emailRule(tc.value)})
			if tc.wantMessage == "" {
				if err != nil {
					t.Fatalf("Validate() = %v, want nil", err)
				}
				return
			}
			if err == nil {
				t.Fatalf("Validate() = nil, want %q", tc.wantMessage)
			}
			if err.Status != http.StatusBadRequest || err.Envelope.Error.Code != apierror.CodeValidationError || err.Envelope.Error.Message != apierror.MessageValidationError {
				t.Fatalf("unexpected APIError: %+v", err)
			}
			if len(err.Envelope.Error.Details) != 1 || err.Envelope.Error.Details["email"] != tc.wantMessage {
				t.Fatalf("details = %#v, want email=%q", err.Envelope.Error.Details, tc.wantMessage)
			}
		})
	}
}

func TestValidateEmailLengthBounds(t *testing.T) {
	local := strings.Repeat("a", 65)
	domain := "example.com"
	tooLong := local + "@" + domain
	err := Validate([]FieldRule{emailRule(tooLong)})
	if err == nil || err.Envelope.Error.Details["email"] != messageEmailInvalid {
		t.Fatalf("overlong local part = %+v, want invalid email message", err)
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
	if maxErr == nil || maxErr.Envelope.Error.Details["email"] != messageFieldTooLong {
		t.Fatalf("email max runes = %+v, want too long message", maxErr)
	}
}

func TestValidatePasswordRules(t *testing.T) {
	cases := []struct {
		name        string
		value       string
		wantMessage string
	}{
		{name: "required empty", value: "", wantMessage: messageFieldRequired},
		{name: "too short", value: "1234567", wantMessage: messageFieldTooShort},
		{name: "exactly eight pass", value: "12345678", wantMessage: ""},
		{name: "no trim counts spaces", value: "1234567 ", wantMessage: ""},
		{name: "unicode eight runes pass", value: "éééééééé", wantMessage: ""},
		{name: "unicode seven runes fail despite bytes", value: "ééééééé", wantMessage: messageFieldTooShort},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := Validate([]FieldRule{passwordRule(tc.value)})
			if tc.wantMessage == "" {
				if err != nil {
					t.Fatalf("Validate() = %v, want nil", err)
				}
				return
			}
			if err == nil || err.Envelope.Error.Details["password"] != tc.wantMessage {
				t.Fatalf("Validate() = %+v, want %q", err, tc.wantMessage)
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
	if err == nil || err.Envelope.Error.Details["password"] != messageFieldTooShort {
		t.Fatalf("password with 7 raw runes = %+v, want too short message", err)
	}
}

func TestValidateTitleAndContentRequiredNonBlank(t *testing.T) {
	titleErr := Validate([]FieldRule{titleRule("   ")})
	if titleErr == nil || titleErr.Envelope.Error.Details["title"] != messageFieldRequired {
		t.Fatalf("blank title = %+v, want required message", titleErr)
	}

	contentErr := Validate([]FieldRule{contentRule("\t\n ")})
	if contentErr == nil || contentErr.Envelope.Error.Details["content"] != messageFieldRequired {
		t.Fatalf("blank content = %+v, want required message", contentErr)
	}

	if err := Validate([]FieldRule{titleRule("  valid  "), contentRule("  body  ")}); err != nil {
		t.Fatalf("valid title/content = %v, want nil", err)
	}

	maxErr := Validate([]FieldRule{titleRule(strings.Repeat("é", 201))})
	if maxErr == nil || maxErr.Envelope.Error.Details["title"] != messageFieldTooLong {
		t.Fatalf("overlong unicode title = %+v, want too long message", maxErr)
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
	if err.Status != http.StatusBadRequest || err.Envelope.Error.Code != apierror.CodeValidationError || err.Envelope.Error.Message != apierror.MessageValidationError {
		t.Fatalf("unexpected APIError: %+v", err)
	}

	want := map[string]string{
		"email":    messageEmailInvalid,
		"password": messageFieldTooShort,
		"title":    messageFieldRequired,
		"nickname": messageFieldTooShort,
	}
	if len(err.Envelope.Error.Details) != len(want) {
		t.Fatalf("details = %#v, want %d entries", err.Envelope.Error.Details, len(want))
	}
	for field, message := range want {
		if got := err.Envelope.Error.Details[field]; got != message {
			t.Fatalf("details[%q] = %q, want %q", field, got, message)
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
	if requiredFirst == nil || requiredFirst.Envelope.Error.Details["email"] != messageFieldRequired {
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
	if formatFirst == nil || formatFirst.Envelope.Error.Details["email"] != messageEmailInvalid {
		t.Fatalf("format precedence = %+v, want invalid email", formatFirst)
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
	encoded, marshalErr := json.Marshal(err.Envelope)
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
		apierror.WriteError(w, r, apiErr)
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
	if decoded.Error["code"] != apierror.CodeValidationError {
		t.Fatalf("error.code = %v, want %q", decoded.Error["code"], apierror.CodeValidationError)
	}
	if decoded.Error["message"] != apierror.MessageValidationError {
		t.Fatalf("error.message = %v, want %q", decoded.Error["message"], apierror.MessageValidationError)
	}
	if decoded.Error["requestId"] != fixedTestRequestID {
		t.Fatalf("error.requestId = %v, want %q", decoded.Error["requestId"], fixedTestRequestID)
	}
	details, ok := decoded.Error["details"].(map[string]any)
	if !ok || len(details) != 3 {
		t.Fatalf("details = %#v, want 3 entries", decoded.Error["details"])
	}
	for field, want := range map[string]string{
		"email":    messageEmailInvalid,
		"password": messageFieldTooShort,
		"title":    messageFieldRequired,
	} {
		if got := details[field]; got != want {
			t.Fatalf("details[%q] = %#v, want %q", field, got, want)
		}
	}
	body := rec.Body.String()
	for _, leaked := range []string{"not-an-email", "pw-sec", "my-secret-body"} {
		if strings.Contains(body, leaked) {
			t.Fatalf("400 response echoed input value %q: %s", leaked, body)
		}
	}
}
