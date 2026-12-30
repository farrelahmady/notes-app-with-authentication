package auth

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"peo.local/app/internal/httpapi"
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

func TestDecodeCredentialsRequestAllowsMissingFieldsForValidation(t *testing.T) {
	got, err := DecodeCredentialsRequest(decodeBodyRequest(`{}`))
	if err != nil {
		t.Fatalf("DecodeCredentialsRequest() error = %v, want nil", err)
	}
	if got.Email != "" || got.Password != "" {
		t.Fatalf("decoded empty object = %+v, want zero credentials", got)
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
			assertDecodeError(t, err, http.StatusBadRequest, httpapi.CodeValidationError, "body", DetailCodeInvalidJSON)
			assertNoEcho(t, err, "secret-pw", "user@example.com", "trailing")
		})
	}
}

func TestDecodeJSONObjectRejectsUnknownFieldsAndWrongTypes(t *testing.T) {
	cases := []struct {
		name      string
		body      string
		wantField string
		wantCode  string
	}{
		{
			name:      "unknown field",
			body:      `{"email":"user@example.com","password":"secret-pw","role":"admin"}`,
			wantField: "body",
			wantCode:  DetailCodeUnknownField,
		},
		{
			name:      "field name wrong case",
			body:      `{"Email":"user@example.com","password":"secret-pw"}`,
			wantField: "body",
			wantCode:  DetailCodeUnknownField,
		},
		{
			name:      "duplicate field",
			body:      `{"email":"user@example.com","password":"secret-pw","password":"other-pw"}`,
			wantField: "body",
			wantCode:  DetailCodeInvalidJSON,
		},
		{
			name:      "email wrong type",
			body:      `{"email":123,"password":"secret-pw"}`,
			wantField: FieldEmail,
			wantCode:  DetailCodeInvalidType,
		},
		{
			name:      "password wrong type",
			body:      `{"email":"user@example.com","password":["secret-pw"]}`,
			wantField: FieldPassword,
			wantCode:  DetailCodeInvalidType,
		},
		{
			name:      "password object type",
			body:      `{"email":"user@example.com","password":{"value":"secret-pw"}}`,
			wantField: FieldPassword,
			wantCode:  DetailCodeInvalidType,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := DecodeCredentialsRequest(decodeBodyRequest(tc.body))
			if err == nil {
				t.Fatal("DecodeCredentialsRequest() = nil, want validation error")
			}
			assertDecodeError(t, err, http.StatusBadRequest, httpapi.CodeValidationError, tc.wantField, tc.wantCode)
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
	assertDecodeError(t, err, http.StatusBadRequest, httpapi.CodeValidationError, "body", httpapi.DetailCodeMaxLength)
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

func assertDecodeError(t *testing.T, err *httpapi.APIError, status int, code, field, detailCode string) {
	t.Helper()
	if err.Status != status {
		t.Fatalf("status = %d, want %d", err.Status, status)
	}
	if err.Code != code {
		t.Fatalf("code = %q, want %q", err.Code, code)
	}
	if len(err.Details) != 1 {
		t.Fatalf("details = %#v, want 1 entry", err.Details)
	}
	if err.Details[0].Field != field || err.Details[0].Code != detailCode {
		t.Fatalf("detail = %+v, want field=%q code=%q", err.Details[0], field, detailCode)
	}
	if err.Details[0].Message == "" {
		t.Fatal("detail message must be non-empty")
	}
}

func assertNoEcho(t *testing.T, err *httpapi.APIError, secrets ...string) {
	t.Helper()
	encoded, marshalErr := json.Marshal(err)
	if marshalErr != nil {
		t.Fatalf("marshal APIError: %v", marshalErr)
	}
	serialized := string(encoded)
	for _, secret := range secrets {
		if secret != "" && strings.Contains(serialized, secret) {
			t.Fatalf("decode error echoed %q: %s", secret, serialized)
		}
	}
}
