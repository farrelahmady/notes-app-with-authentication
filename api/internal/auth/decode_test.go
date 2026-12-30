package auth

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"peo.local/app/internal/apierror"
)

func decodeBodyRequest(body string) *http.Request {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/register", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	return req
}

func TestDecodeCredentialsRequestAcceptsValidObject(t *testing.T) {
	req := decodeBodyRequest(`{"email":"  User@Example.COM ","password":"  secret-pw  "}`)
	got, err := DecodeCredentialsRequest(req)
	if err != nil {
		t.Fatalf("DecodeCredentialsRequest() error = %v, want nil", err)
	}
	if got.Email != "  User@Example.COM " || got.Password != "  secret-pw  " {
		t.Fatalf("decoded credentials = %+v, want raw values for service normalization", got)
	}
}

func TestDecodeCredentialsRequestAcceptsCharsetContentType(t *testing.T) {
	req := decodeBodyRequest(`{"email":"user@example.com","password":"secret-pw"}`)
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	if _, err := DecodeCredentialsRequest(req); err != nil {
		t.Fatalf("DecodeCredentialsRequest() error = %v, want nil", err)
	}
}

func TestDecodeCredentialsRequestAllowsMissingFieldsForValidation(t *testing.T) {
	got, err := DecodeCredentialsRequest(decodeBodyRequest(`{}`))
	if err != nil {
		t.Fatalf("DecodeCredentialsRequest() error = %v, want nil", err)
	}
	if got.Email != "" || got.Password != "" {
		t.Fatalf("decoded empty object = %+v, want zero credentials", got)
	}
}

func TestDecodeCredentialsRequestRejectsUnsupportedContentType(t *testing.T) {
	for _, contentType := range []string{"", "text/plain", "application/x-www-form-urlencoded"} {
		t.Run(contentType, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/register",
				strings.NewReader(`{"email":"user@example.com","password":"secret-pw"}`))
			if contentType != "" {
				req.Header.Set("Content-Type", contentType)
			}
			_, err := DecodeCredentialsRequest(req)
			if err == nil {
				t.Fatal("DecodeCredentialsRequest() = nil, want validation error")
			}
			assertDecodeError(t, err, http.StatusBadRequest, apierror.CodeValidationError, apierror.FieldContentType)
			assertNoEcho(t, err, "secret-pw", "user@example.com")
		})
	}
}

func TestDecodeJSONObjectRejectsMalformedAndNonObjectBodies(t *testing.T) {
	cases := []struct {
		name string
		body string
	}{
		{name: "empty", body: ""},
		{name: "whitespace", body: "  \n\t "},
		{name: "truncated", body: `{"email":"user@example.com","password":"secret-pw"`},
		{name: "array", body: `[]`},
		{name: "null", body: `null`},
		{name: "string", body: `"value"`},
		{name: "trailing object", body: `{"email":"user@example.com","password":"secret-pw"} {}`},
		{name: "trailing garbage", body: `{"email":"user@example.com","password":"secret-pw"} trailing`},
		{name: "syntax error", body: `{"email":,}`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := DecodeCredentialsRequest(decodeBodyRequest(tc.body))
			if err == nil {
				t.Fatal("DecodeCredentialsRequest() = nil, want validation error")
			}
			assertDecodeError(t, err, http.StatusBadRequest, apierror.CodeValidationError, "body")
			assertNoEcho(t, err, "secret-pw", "user@example.com", "trailing")
		})
	}
}

func TestDecodeJSONObjectRejectsUnknownFieldsAndWrongTypes(t *testing.T) {
	cases := []struct {
		name      string
		body      string
		wantField string
	}{
		{
			name:      "unknown field",
			body:      `{"email":"user@example.com","password":"secret-pw","role":"admin"}`,
			wantField: "body",
		},
		{
			name:      "field name wrong case",
			body:      `{"Email":"user@example.com","password":"secret-pw"}`,
			wantField: "body",
		},
		{
			name:      "duplicate field",
			body:      `{"email":"user@example.com","password":"secret-pw","password":"other-pw"}`,
			wantField: "body",
		},
		{
			name:      "email wrong type",
			body:      `{"email":123,"password":"secret-pw"}`,
			wantField: FieldEmail,
		},
		{
			name:      "password wrong type",
			body:      `{"email":"user@example.com","password":["secret-pw"]}`,
			wantField: FieldPassword,
		},
		{
			name:      "password object type",
			body:      `{"email":"user@example.com","password":{"value":"secret-pw"}}`,
			wantField: FieldPassword,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := DecodeCredentialsRequest(decodeBodyRequest(tc.body))
			if err == nil {
				t.Fatal("DecodeCredentialsRequest() = nil, want validation error")
			}
			assertDecodeError(t, err, http.StatusBadRequest, apierror.CodeValidationError, tc.wantField)
			assertNoEcho(t, err, "secret-pw", "user@example.com")
		})
	}
}

func TestDecodeJSONObjectRejectsOversizedBody(t *testing.T) {
	secret := "super-secret-password"
	body := `{"email":"user@example.com","password":"` + strings.Repeat("a", MaxJSONBodyBytes) + secret + `"}`
	if len(body) <= MaxJSONBodyBytes {
		t.Fatalf("test body length = %d, want > %d", len(body), MaxJSONBodyBytes)
	}

	_, err := DecodeCredentialsRequest(decodeBodyRequest(body))
	if err == nil {
		t.Fatal("DecodeCredentialsRequest() = nil, want validation error")
	}
	assertDecodeError(t, err, http.StatusBadRequest, apierror.CodeValidationError, "body")
	assertNoEcho(t, err, secret, "user@example.com")
}

func TestDecodeJSONObjectAcceptsBodyAtSizeLimit(t *testing.T) {
	prefix := `{"email":"user@example.com","password":"`
	suffix := `"}`
	password := strings.Repeat("a", MaxJSONBodyBytes-len(prefix)-len(suffix))
	body := prefix + password + suffix
	if len(body) != MaxJSONBodyBytes {
		t.Fatalf("test body length = %d, want %d", len(body), MaxJSONBodyBytes)
	}

	got, err := DecodeCredentialsRequest(decodeBodyRequest(body))
	if err != nil {
		t.Fatalf("DecodeCredentialsRequest() at limit error = %v, want nil", err)
	}
	if len(got.Password) != len(password) {
		t.Fatalf("decoded password length = %d, want %d", len(got.Password), len(password))
	}
}

func assertDecodeError(t *testing.T, err *apierror.APIError, status int, code, field string) {
	t.Helper()
	if err.Status != status {
		t.Fatalf("status = %d, want %d", err.Status, status)
	}
	if err.Envelope.Error.Code != code {
		t.Fatalf("code = %q, want %q", err.Envelope.Error.Code, code)
	}
	if err.Envelope.Error.Message != apierror.MessageValidationError {
		t.Fatalf("message = %q, want %q", err.Envelope.Error.Message, apierror.MessageValidationError)
	}
	if len(err.Envelope.Error.Details) != 1 {
		t.Fatalf("details = %#v, want 1 entry", err.Envelope.Error.Details)
	}
	if message := err.Envelope.Error.Details[field]; strings.TrimSpace(message) == "" {
		t.Fatalf("detail[%q] = %q, want non-empty safe message; details=%#v", field, message, err.Envelope.Error.Details)
	}
}

func assertNoEcho(t *testing.T, err *apierror.APIError, secrets ...string) {
	t.Helper()
	encoded, marshalErr := json.Marshal(err.Envelope)
	if marshalErr != nil {
		t.Fatalf("marshal APIError envelope: %v", marshalErr)
	}
	serialized := string(encoded)
	for _, secret := range secrets {
		if secret != "" && strings.Contains(serialized, secret) {
			t.Fatalf("decode error echoed %q: %s", secret, serialized)
		}
	}
}
