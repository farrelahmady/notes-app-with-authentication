package apierror

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type testCredentials struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

type testNote struct {
	Title   string `json:"title"`
	Content string `json:"content"`
}

func jsonDecodeRequest(body, contentType string) *http.Request {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/test", strings.NewReader(body))
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	return req
}

func assertValidationAPIError(t *testing.T, apiErr *APIError, wantField string) {
	t.Helper()
	if apiErr == nil {
		t.Fatal("DecodeJSON() = nil, want validation error")
	}
	if apiErr.Status != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", apiErr.Status)
	}
	if apiErr.Envelope.Error.Code != CodeValidationError {
		t.Fatalf("code = %q, want %q", apiErr.Envelope.Error.Code, CodeValidationError)
	}
	if apiErr.Envelope.Error.Message != MessageValidationError {
		t.Fatalf("message = %q, want %q", apiErr.Envelope.Error.Message, MessageValidationError)
	}
	if apiErr.Envelope.Error.RequestID != "" {
		t.Fatalf("decoder must not set requestId: %q", apiErr.Envelope.Error.RequestID)
	}
	if len(apiErr.Envelope.Error.Details) != 1 {
		t.Fatalf("details = %#v, want exactly one entry", apiErr.Envelope.Error.Details)
	}
	message := apiErr.Envelope.Error.Details[wantField]
	if strings.TrimSpace(message) == "" {
		t.Fatalf("details[%q] is empty: %#v", wantField, apiErr.Envelope.Error.Details)
	}
}

func assertSafeDetails(t *testing.T, apiErr *APIError, forbidden ...string) {
	t.Helper()
	serialized, err := json.Marshal(apiErr.Envelope)
	if err != nil {
		t.Fatalf("marshal error envelope: %v", err)
	}
	text := string(serialized)
	lower := strings.ToLower(text)
	for _, marker := range []string{"json:", "cannot unmarshal", "unexpected eof", "invalid character", "go struct field", "syntax error"} {
		if strings.Contains(lower, marker) {
			t.Fatalf("validation response leaked raw Go decoder error %q: %s", marker, text)
		}
	}
	for _, value := range forbidden {
		if value != "" && strings.Contains(text, value) {
			t.Fatalf("validation response leaked input %q: %s", value, text)
		}
	}
}

func TestDecodeJSONAcceptsValidObjectAndCharset(t *testing.T) {
	contentTypes := []string{
		"application/json",
		"application/json; charset=utf-8",
		"Application/JSON; Charset=UTF-8",
	}
	for _, contentType := range contentTypes {
		t.Run(contentType, func(t *testing.T) {
			var got testCredentials
			err := DecodeJSON(jsonDecodeRequest(`{"email":"user@example.com","password":"secret-pw"}`, contentType), &got)
			if err != nil {
				t.Fatalf("DecodeJSON() error = %v, want nil", err)
			}
			if got.Email != "user@example.com" || got.Password != "secret-pw" {
				t.Fatalf("decoded = %+v", got)
			}
		})
	}
}

func TestDecodeJSONAllowsEmptyObjectForHandlerValidation(t *testing.T) {
	var got testCredentials
	if err := DecodeJSON(jsonDecodeRequest(`{}`, "application/json"), &got); err != nil {
		t.Fatalf("DecodeJSON({}) error = %v, want nil", err)
	}
	if got.Email != "" || got.Password != "" {
		t.Fatalf("decoded = %+v, want zero fields", got)
	}
}

func TestDecodeJSONRejectsUnsupportedContentType(t *testing.T) {
	cases := []struct {
		name        string
		contentType string
	}{
		{name: "missing", contentType: ""},
		{name: "text plain", contentType: "text/plain"},
		{name: "form encoded", contentType: "application/x-www-form-urlencoded"},
		{name: "malformed parameters", contentType: "application/json; charset="},
		{name: "json suffix rejected", contentType: "application/problem+json"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var got testCredentials
			err := DecodeJSON(jsonDecodeRequest(`{"email":"user@example.com","password":"secret-pw"}`, tc.contentType), &got)
			assertValidationAPIError(t, err, FieldContentType)
			assertSafeDetails(t, err, "secret-pw", "user@example.com")
		})
	}
}

func TestDecodeJSONRejectsEmptyAndMalformedBodies(t *testing.T) {
	cases := []struct {
		name string
		body string
	}{
		{name: "empty", body: ""},
		{name: "whitespace only", body: " \n\t "},
		{name: "malformed", body: `{"email":,}`},
		{name: "truncated", body: `{"email":"user@example.com","password":"secret-pw"`},
		{name: "array", body: `[]`},
		{name: "null", body: `null`},
		{name: "string", body: `"value"`},
		{name: "trailing object", body: `{"email":"user@example.com","password":"secret-pw"} {}`},
		{name: "trailing garbage", body: `{"email":"user@example.com","password":"secret-pw"} trailing`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var got testCredentials
			err := DecodeJSON(jsonDecodeRequest(tc.body, "application/json"), &got)
			assertValidationAPIError(t, err, FieldBody)
			assertSafeDetails(t, err, "secret-pw", "user@example.com", "trailing")
		})
	}
}

func TestDecodeJSONRejectsWrongFieldTypesWithSafeFieldDetail(t *testing.T) {
	cases := []struct {
		name      string
		body      string
		wantField string
		secret    string
	}{
		{
			name:      "email wrong type",
			body:      `{"email":123456789,"password":"secret-pw"}`,
			wantField: "email",
			secret:    "123456789",
		},
		{
			name:      "password wrong type",
			body:      `{"email":"user@example.com","password":["secret-pw"]}`,
			wantField: "password",
			secret:    "secret-pw",
		},
		{
			name:      "password object type",
			body:      `{"email":"user@example.com","password":{"value":"secret-pw"}}`,
			wantField: "password",
			secret:    "secret-pw",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var got testCredentials
			err := DecodeJSON(jsonDecodeRequest(tc.body, "application/json"), &got)
			assertValidationAPIError(t, err, tc.wantField)
			assertSafeDetails(t, err, tc.secret, "user@example.com")
		})
	}
}

func TestDecodeJSONUnknownFieldPolicies(t *testing.T) {
	t.Run("default strict rejects unknown, case-mismatched, and duplicate keys", func(t *testing.T) {
		cases := []struct {
			name string
			body string
		}{
			{name: "unknown", body: `{"email":"user@example.com","password":"secret-pw","role":"admin"}`},
			{name: "wrong case", body: `{"Email":"user@example.com","password":"secret-pw"}`},
			{name: "duplicate", body: `{"email":"a@example.com","email":"b@example.com","password":"secret-pw"}`},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				var got testCredentials
				err := DecodeJSON(jsonDecodeRequest(tc.body, "application/json"), &got)
				assertValidationAPIError(t, err, FieldBody)
				assertSafeDetails(t, err, "secret-pw", "admin", "a@example.com", "b@example.com")
			})
		}
	})

	t.Run("ignore policy preserves lenient notes behavior", func(t *testing.T) {
		var got testNote
		body := `{"title":"Judul","content":"Isi","id":99,"user_id":42,"unknown":"ignored"}`
		err := DecodeJSON(
			jsonDecodeRequest(body, "application/json"),
			&got,
			WithIgnoreUnknownFields(),
		)
		if err != nil {
			t.Fatalf("DecodeJSON() error = %v, want nil", err)
		}
		if got.Title != "Judul" || got.Content != "Isi" {
			t.Fatalf("decoded note = %+v", got)
		}
	})

	t.Run("ignore policy rejects case-mismatched known fields", func(t *testing.T) {
		cases := []struct {
			name string
			body string
		}{
			{name: "Title capitalized", body: `{"Title":"Judul","content":"Isi"}`},
			{name: "CONTENT uppercase", body: `{"title":"Judul","CONTENT":"Isi"}`},
			{name: "mixed case both", body: `{"TiTlE":"Judul","CoNtEnT":"Isi"}`},
			{name: "mixed case alongside lowercase", body: `{"title":"Judul","content":"Isi","Title":"Lain"}`},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				var got testNote
				err := DecodeJSON(
					jsonDecodeRequest(tc.body, "application/json"),
					&got,
					WithIgnoreUnknownFields(),
				)
				assertValidationAPIError(t, err, FieldBody)
				assertSafeDetails(t, err, "Judul", "Isi", "Lain")
			})
		}
	})
}

func TestDecodeJSONBodySizeLimits(t *testing.T) {
	prefix := `{"email":"user@example.com","password":"`
	suffix := `"}`
	secret := "oversized-secret"

	atLimitPassword := strings.Repeat("a", int(DefaultMaxBodyBytes)-len(prefix)-len(suffix))
	var atLimit testCredentials
	if err := DecodeJSON(jsonDecodeRequest(prefix+atLimitPassword+suffix, "application/json"), &atLimit); err != nil {
		t.Fatalf("body at limit error = %v, want nil", err)
	}
	if len(atLimit.Password) != len(atLimitPassword) {
		t.Fatalf("decoded password length = %d, want %d", len(atLimit.Password), len(atLimitPassword))
	}

	overLimitBody := prefix + atLimitPassword + secret + suffix
	var overLimit testCredentials
	err := DecodeJSON(jsonDecodeRequest(overLimitBody, "application/json"), &overLimit)
	assertValidationAPIError(t, err, FieldBody)
	assertSafeDetails(t, err, secret, "user@example.com")

	var unlimited testCredentials
	if err := DecodeJSON(jsonDecodeRequest(overLimitBody, "application/json"), &unlimited, WithMaxBodyBytes(0)); err != nil {
		t.Fatalf("unlimited decoder error = %v, want nil", err)
	}
}

func TestDecodeJSONCustomSizeLimitBoundary(t *testing.T) {
	body := `{"email":"a@example.com","password":"secret-pw"}`
	var got testCredentials
	if err := DecodeJSON(jsonDecodeRequest(body, "application/json"), &got, WithMaxBodyBytes(int64(len(body)))); err != nil {
		t.Fatalf("body at custom limit error = %v, want nil", err)
	}
	err := DecodeJSON(jsonDecodeRequest(body, "application/json"), &got, WithMaxBodyBytes(int64(len(body)-1)))
	assertValidationAPIError(t, err, FieldBody)
	assertSafeDetails(t, err, "secret-pw")
}

func TestDecodeJSONObjectAliasMatchesDecodeJSON(t *testing.T) {
	var got testCredentials
	if err := DecodeJSONObject(jsonDecodeRequest(`{"email":"user@example.com","password":"secret-pw"}`, "application/json"), &got); err != nil {
		t.Fatalf("DecodeJSONObject() error = %v, want nil", err)
	}
	if got.Email != "user@example.com" {
		t.Fatalf("email = %q", got.Email)
	}
}
