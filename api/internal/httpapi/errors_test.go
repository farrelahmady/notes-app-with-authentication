package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const fixedTestRequestID = "0123456789abcdef0123456789abcdef"

type decodedEnvelope struct {
	Error map[string]any `json:"error"`
}

func decodeEnvelope(t *testing.T, body []byte) decodedEnvelope {
	t.Helper()
	var decoded decodedEnvelope
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatalf("decode error envelope: %v; body=%s", err, string(body))
	}
	if decoded.Error == nil {
		t.Fatalf("missing error object in body: %s", string(body))
	}
	return decoded
}

func TestWriteErrorContract(t *testing.T) {
	details := []ErrorDetail{{
		Field:   "email",
		Code:    "invalid_email",
		Message: "Email is invalid.",
	}}

	cases := []struct {
		name       string
		apiErr     *APIError
		status     int
		code       string
		message    string
		hasDetails bool
	}{
		{
			name:       "validation",
			apiErr:     Validation(details),
			status:     http.StatusBadRequest,
			code:       "VALIDATION_ERROR",
			message:    "Validation failed.",
			hasDetails: true,
		},
		{
			name:    "invalid credentials",
			apiErr:  InvalidCredentials(),
			status:  http.StatusUnauthorized,
			code:    "INVALID_CREDENTIALS",
			message: "Invalid email or password.",
		},
		{
			name:    "unauthenticated",
			apiErr:  Unauthenticated(),
			status:  http.StatusUnauthorized,
			code:    "unauthenticated",
			message: "Authentication is required.",
		},
		{
			name:    "not found",
			apiErr:  NotFound(),
			status:  http.StatusNotFound,
			code:    "not_found",
			message: "Resource not found.",
		},
		{
			name:    "email conflict",
			apiErr:  EmailConflict(),
			status:  http.StatusConflict,
			code:    "EMAIL_ALREADY_EXISTS",
			message: "Email is already registered.",
		},
		{
			name:    "internal",
			apiErr:  Internal(errors.New("database password leaked")),
			status:  http.StatusInternalServerError,
			code:    "INTERNAL_ERROR",
			message: "Internal server error.",
		},
		{
			name:    "method not allowed",
			apiErr:  MethodNotAllowed(),
			status:  http.StatusMethodNotAllowed,
			code:    "method_not_allowed",
			message: "Method not allowed.",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/test", nil)
			req = req.WithContext(WithRequestID(req.Context(), fixedTestRequestID))
			rec := httptest.NewRecorder()

			WriteError(rec, req, tc.apiErr)

			if rec.Code != tc.status {
				t.Fatalf("status = %d, want %d", rec.Code, tc.status)
			}
			if got := rec.Header().Get("Content-Type"); got != "application/json" {
				t.Fatalf("Content-Type = %q, want application/json", got)
			}
			if got := rec.Header().Get(RequestIDHeader); got != fixedTestRequestID {
				t.Fatalf("X-Request-ID header = %q, want %q", got, fixedTestRequestID)
			}

			decoded := decodeEnvelope(t, rec.Body.Bytes())
			if got, _ := decoded.Error["code"].(string); got != tc.code {
				t.Fatalf("error.code = %q, want %q", got, tc.code)
			}
			if got, _ := decoded.Error["message"].(string); got != tc.message {
				t.Fatalf("error.message = %q, want %q", got, tc.message)
			}
			if got, _ := decoded.Error["requestId"].(string); got != fixedTestRequestID {
				t.Fatalf("error.requestId = %q, want %q", got, fixedTestRequestID)
			}
			if got, _ := decoded.Error["requestId"].(string); strings.TrimSpace(got) == "" {
				t.Fatal("error.requestId must be non-empty")
			}

			rawDetails, hasDetails := decoded.Error["details"]
			if hasDetails != tc.hasDetails {
				t.Fatalf("details present = %v, want %v; body=%s", hasDetails, tc.hasDetails, rec.Body.String())
			}
			if tc.hasDetails {
				list, ok := rawDetails.([]any)
				if !ok || len(list) != 1 {
					t.Fatalf("details = %#v, want one detail", rawDetails)
				}
				first, ok := list[0].(map[string]any)
				if !ok {
					t.Fatalf("detail entry = %#v, want object", list[0])
				}
				if first["field"] != "email" || first["code"] != "invalid_email" || first["message"] != "Email is invalid." {
					t.Fatalf("unexpected detail: %#v", first)
				}
			}

			if tc.status == http.StatusInternalServerError {
				if strings.Contains(rec.Body.String(), "database password leaked") {
					t.Fatalf("500 body leaked internal cause: %s", rec.Body.String())
				}
			}
		})
	}
}

func TestValidationAlwaysIncludesDetailsArray(t *testing.T) {
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/test", nil)
	req = req.WithContext(WithRequestID(req.Context(), fixedTestRequestID))

	WriteError(rec, req, Validation(nil))

	decoded := decodeEnvelope(t, rec.Body.Bytes())
	rawDetails, ok := decoded.Error["details"]
	if !ok {
		t.Fatalf("validation response must include details: %s", rec.Body.String())
	}
	list, ok := rawDetails.([]any)
	if !ok || len(list) != 0 {
		t.Fatalf("details = %#v, want empty array", rawDetails)
	}
}

func TestWriteErrorWithoutMiddlewareGeneratesRequestID(t *testing.T) {
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	req.Header.Set(RequestIDHeader, "client-supplied-id")

	WriteError(rec, req, NotFound())

	headerID := rec.Header().Get(RequestIDHeader)
	if headerID == "" {
		t.Fatal("X-Request-ID header must be generated without middleware")
	}
	if headerID == "client-supplied-id" {
		t.Fatal("client-supplied request ID must not be trusted")
	}
	if len(headerID) != 32 {
		t.Fatalf("generated request ID length = %d, want 32", len(headerID))
	}
	decoded := decodeEnvelope(t, rec.Body.Bytes())
	if got, _ := decoded.Error["requestId"].(string); got != headerID {
		t.Fatalf("body requestId = %q, header = %q", got, headerID)
	}
}

func TestWriteErrorUnknownErrorIsSanitizedInternal(t *testing.T) {
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	req = req.WithContext(WithRequestID(req.Context(), fixedTestRequestID))

	WriteError(rec, req, errors.New("SQL SELECT password FROM users; stack trace: secret"))

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", rec.Code)
	}
	body := rec.Body.String()
	for _, leaked := range []string{"SQL", "SELECT", "password", "stack trace", "secret"} {
		if strings.Contains(body, leaked) {
			t.Fatalf("500 body leaked %q: %s", leaked, body)
		}
	}
	decoded := decodeEnvelope(t, rec.Body.Bytes())
	if decoded.Error["code"] != "INTERNAL_ERROR" || decoded.Error["message"] != "Internal server error." {
		t.Fatalf("unexpected 500 envelope: %#v", decoded.Error)
	}
}

func TestNotFoundIsOpaqueAndIndistinguishable(t *testing.T) {
	newRequest := func() *http.Request {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/notes/987654321", nil)
		return req.WithContext(WithRequestID(req.Context(), fixedTestRequestID))
	}

	missingRec := httptest.NewRecorder()
	WriteError(missingRec, newRequest(), NotFound())

	foreignRec := httptest.NewRecorder()
	WriteError(foreignRec, newRequest(), NotFound())

	if missingRec.Code != http.StatusNotFound || foreignRec.Code != http.StatusNotFound {
		t.Fatalf("statuses = %d, %d; want 404, 404", missingRec.Code, foreignRec.Code)
	}
	if !bytes.Equal(missingRec.Body.Bytes(), foreignRec.Body.Bytes()) {
		t.Fatalf("404 bodies differ:\nmissing=%s\nforeign=%s", missingRec.Body.String(), foreignRec.Body.String())
	}
	if strings.Contains(missingRec.Body.String(), "987654321") {
		t.Fatalf("404 body leaked resource identifier: %s", missingRec.Body.String())
	}
	decoded := decodeEnvelope(t, missingRec.Body.Bytes())
	if decoded.Error["code"] != "not_found" || decoded.Error["message"] != "Resource not found." {
		t.Fatalf("unexpected 404 envelope: %#v", decoded.Error)
	}
	if _, hasDetails := decoded.Error["details"]; hasDetails {
		t.Fatalf("404 must not include details: %s", missingRec.Body.String())
	}
}
