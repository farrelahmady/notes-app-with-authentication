package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"peo.local/app/internal/apierror"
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
	details := map[string]string{
		"email": "Email tidak valid.",
		"body":  "Body permintaan wajib diisi.",
	}

	cases := []struct {
		name       string
		apiErr     *apierror.APIError
		status     int
		code       string
		message    string
		hasDetails bool
	}{
		{
			name:       "validation",
			apiErr:     apierror.ValidationError(details),
			status:     http.StatusBadRequest,
			code:       apierror.CodeValidationError,
			message:    apierror.MessageValidationError,
			hasDetails: true,
		},
		{
			name:    "invalid credentials",
			apiErr:  apierror.InvalidCredentialsError(),
			status:  http.StatusUnauthorized,
			code:    apierror.CodeInvalidCredentials,
			message: apierror.MessageInvalidCredentials,
		},
		{
			name:    "unauthenticated",
			apiErr:  apierror.UnauthenticatedError(),
			status:  http.StatusUnauthorized,
			code:    apierror.CodeUnauthenticated,
			message: apierror.MessageUnauthenticated,
		},
		{
			name:    "not found",
			apiErr:  apierror.NotFoundError(),
			status:  http.StatusNotFound,
			code:    apierror.CodeNotFound,
			message: apierror.MessageNotFound,
		},
		{
			name:    "email conflict",
			apiErr:  apierror.EmailAlreadyExistsError(),
			status:  http.StatusConflict,
			code:    apierror.CodeEmailAlreadyExists,
			message: apierror.MessageEmailAlreadyExists,
		},
		{
			name:    "internal",
			apiErr:  apierror.InternalError(errors.New("database password leaked")),
			status:  http.StatusInternalServerError,
			code:    apierror.CodeInternalError,
			message: apierror.MessageInternalError,
		},
		{
			name:    "method not allowed",
			apiErr:  apierror.MethodNotAllowedError(),
			status:  http.StatusMethodNotAllowed,
			code:    apierror.CodeMethodNotAllowed,
			message: apierror.MessageMethodNotAllowed,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/test", nil)
			req = req.WithContext(WithRequestID(req.Context(), fixedTestRequestID))
			rec := httptest.NewRecorder()

			apierror.WriteError(rec, req, tc.apiErr)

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

			rawDetails, hasDetails := decoded.Error["details"]
			if hasDetails != tc.hasDetails {
				t.Fatalf("details present = %v, want %v; body=%s", hasDetails, tc.hasDetails, rec.Body.String())
			}
			if tc.hasDetails {
				detailMap, ok := rawDetails.(map[string]any)
				if !ok || len(detailMap) != len(details) {
					t.Fatalf("details = %#v, want %d entries", rawDetails, len(details))
				}
				for field, want := range details {
					if got := detailMap[field]; got != want {
						t.Fatalf("details[%q] = %#v, want %q", field, got, want)
					}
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

func TestWriteErrorOmitsDetailsForValidationWithNilMap(t *testing.T) {
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/test", nil)
	req = req.WithContext(WithRequestID(req.Context(), fixedTestRequestID))

	apierror.WriteError(rec, req, apierror.ValidationError(nil))

	decoded := decodeEnvelope(t, rec.Body.Bytes())
	if _, ok := decoded.Error["details"]; ok {
		t.Fatalf("empty details should be omitted: %s", rec.Body.String())
	}
}

func TestWriteErrorWithoutMiddlewareGeneratesRequestID(t *testing.T) {
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	req.Header.Set(RequestIDHeader, "client-supplied-id")

	apierror.WriteError(rec, req, apierror.NotFoundError())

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

	apierror.WriteError(rec, req, errors.New("SQL SELECT password FROM users; stack trace: secret"))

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
	if decoded.Error["code"] != apierror.CodeInternalError || decoded.Error["message"] != apierror.MessageInternalError {
		t.Fatalf("unexpected 500 envelope: %#v", decoded.Error)
	}
}

func TestNotFoundIsOpaqueAndIndistinguishable(t *testing.T) {
	newRequest := func() *http.Request {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/notes/987654321", nil)
		return req.WithContext(WithRequestID(req.Context(), fixedTestRequestID))
	}

	missingRec := httptest.NewRecorder()
	apierror.WriteError(missingRec, newRequest(), apierror.NotFoundError())

	foreignRec := httptest.NewRecorder()
	apierror.WriteError(foreignRec, newRequest(), apierror.NotFoundError())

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
	if decoded.Error["code"] != apierror.CodeNotFound || decoded.Error["message"] != apierror.MessageNotFound {
		t.Fatalf("unexpected 404 envelope: %#v", decoded.Error)
	}
	if _, hasDetails := decoded.Error["details"]; hasDetails {
		t.Fatalf("404 must not include details: %s", missingRec.Body.String())
	}
}
