package apierror

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const fixedTestRequestID = "0123456789abcdef0123456789abcdef"

type decodedEnvelope struct {
	Error map[string]any `json:"error"`
}

func decodeEnvelope(t *testing.T, body []byte) (map[string]any, decodedEnvelope) {
	t.Helper()
	var top map[string]any
	if err := json.Unmarshal(body, &top); err != nil {
		t.Fatalf("decode top-level JSON: %v; body=%s", err, string(body))
	}
	var decoded decodedEnvelope
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatalf("decode error envelope: %v; body=%s", err, string(body))
	}
	if decoded.Error == nil {
		t.Fatalf("missing error object in body: %s", string(body))
	}
	return top, decoded
}

func TestConstructorsHaveCanonicalCodeMessageAndDetails(t *testing.T) {
	validationDetails := map[string]string{"email": "Email tidak valid."}
	validation := Validation(validationDetails)
	validationDetails["email"] = "mutated after construction"

	cases := []struct {
		name        string
		envelope    ErrorEnvelope
		wantCode    string
		wantMessage string
		wantDetails map[string]string
	}{
		{
			name:        "validation",
			envelope:    validation,
			wantCode:    "VALIDATION_ERROR",
			wantMessage: "Input tidak valid.",
			wantDetails: map[string]string{"email": "Email tidak valid."},
		},
		{
			name:        "unaauthenticated",
			envelope:    Unauthenticated(),
			wantCode:    "UNAUTHENTICATED",
			wantMessage: "Sesi tidak valid atau telah berakhir.",
		},
		{
			name:        "invalid credentials",
			envelope:    InvalidCredentials(),
			wantCode:    "INVALID_CREDENTIALS",
			wantMessage: "Email atau password salah.",
		},
		{
			name:        "not found",
			envelope:    NotFound(),
			wantCode:    "NOT_FOUND",
			wantMessage: "Data tidak ditemukan.",
		},
		{
			name:        "email already exists",
			envelope:    EmailAlreadyExists(),
			wantCode:    "EMAIL_ALREADY_EXISTS",
			wantMessage: "Email sudah terdaftar.",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if tc.envelope.Error.Code != tc.wantCode {
				t.Fatalf("code = %q, want %q", tc.envelope.Error.Code, tc.wantCode)
			}
			if tc.envelope.Error.Message != tc.wantMessage {
				t.Fatalf("message = %q, want %q", tc.envelope.Error.Message, tc.wantMessage)
			}
			if len(tc.wantDetails) == 0 {
				if tc.envelope.Error.Details != nil {
					t.Fatalf("details = %#v, want nil", tc.envelope.Error.Details)
				}
				return
			}
			if len(tc.envelope.Error.Details) != len(tc.wantDetails) {
				t.Fatalf("details = %#v, want %#v", tc.envelope.Error.Details, tc.wantDetails)
			}
			for key, want := range tc.wantDetails {
				if got := tc.envelope.Error.Details[key]; got != want {
					t.Fatalf("details[%q] = %q, want %q", key, got, want)
				}
			}
		})
	}
}

func TestValidationWithNilDetailsOmitsDetails(t *testing.T) {
	envelope := Validation(nil)
	if envelope.Error.Details != nil {
		t.Fatalf("details = %#v, want nil", envelope.Error.Details)
	}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/test", nil)
	req = req.WithContext(WithRequestID(req.Context(), fixedTestRequestID))

	Write(rec, req, StatusValidationError, envelope)

	_, decoded := decodeEnvelope(t, rec.Body.Bytes())
	if _, ok := decoded.Error["details"]; ok {
		t.Fatalf("empty validation details should be omitted: %s", rec.Body.String())
	}
}

func TestWriteEnvelopeContract(t *testing.T) {
	details := map[string]string{
		"email": "Email tidak valid.",
		"body":  "Body permintaan harus berisi JSON yang valid.",
	}

	cases := []struct {
		name          string
		status        int
		envelope      ErrorEnvelope
		wantCode      string
		wantMessage   string
		wantHasDetail bool
	}{
		{
			name:          "validation 400 keeps details",
			status:        http.StatusBadRequest,
			envelope:      Validation(details),
			wantCode:      CodeValidationError,
			wantMessage:   MessageValidationError,
			wantHasDetail: true,
		},
		{
			name:        "unauthenticated 401",
			status:      http.StatusUnauthorized,
			envelope:    Unauthenticated(),
			wantCode:    CodeUnauthenticated,
			wantMessage: MessageUnauthenticated,
		},
		{
			name:        "invalid credentials 401",
			status:      http.StatusUnauthorized,
			envelope:    InvalidCredentials(),
			wantCode:    CodeInvalidCredentials,
			wantMessage: MessageInvalidCredentials,
		},
		{
			name:        "not found 404",
			status:      http.StatusNotFound,
			envelope:    NotFound(),
			wantCode:    CodeNotFound,
			wantMessage: MessageNotFound,
		},
		{
			name:        "email conflict 409",
			status:      http.StatusConflict,
			envelope:    EmailAlreadyExists(),
			wantCode:    CodeEmailAlreadyExists,
			wantMessage: MessageEmailAlreadyExists,
		},
		{
			name:   "non-400 details are stripped",
			status: http.StatusConflict,
			envelope: ErrorEnvelope{Error: ErrorBody{
				Code:    CodeEmailAlreadyExists,
				Message: MessageEmailAlreadyExists,
				Details: map[string]string{"email": "must not leak"},
			}},
			wantCode:    CodeEmailAlreadyExists,
			wantMessage: MessageEmailAlreadyExists,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			rec.Header().Set("Content-Type", "text/html; charset=utf-8")
			req := httptest.NewRequest(http.MethodPost, "/api/v1/test", nil)
			req = req.WithContext(WithRequestID(req.Context(), fixedTestRequestID))

			Write(rec, req, tc.status, tc.envelope)

			if rec.Code != tc.status {
				t.Fatalf("status = %d, want %d", rec.Code, tc.status)
			}
			if got := rec.Header().Get("Content-Type"); got != "application/json" {
				t.Fatalf("Content-Type = %q, want application/json", got)
			}
			if got := rec.Header().Get(RequestIDHeader); got != fixedTestRequestID {
				t.Fatalf("X-Request-ID = %q, want %q", got, fixedTestRequestID)
			}

			top, decoded := decodeEnvelope(t, rec.Body.Bytes())
			if len(top) != 1 {
				t.Fatalf("top-level keys = %#v, want exactly one key", top)
			}
			if _, ok := top["error"]; !ok {
				t.Fatalf("missing top-level error key: %s", rec.Body.String())
			}
			if len(decoded.Error) > 4 {
				t.Fatalf("unexpected error keys: %#v", decoded.Error)
			}
			for key := range decoded.Error {
				switch key {
				case "code", "message", "details", "requestId":
				default:
					t.Fatalf("unexpected error key %q: %#v", key, decoded.Error)
				}
			}

			if got, _ := decoded.Error["code"].(string); got != tc.wantCode || strings.TrimSpace(got) == "" {
				t.Fatalf("error.code = %q, want %q", got, tc.wantCode)
			}
			if got, _ := decoded.Error["message"].(string); got != tc.wantMessage || strings.TrimSpace(got) == "" {
				t.Fatalf("error.message = %q, want %q", got, tc.wantMessage)
			}
			if got, _ := decoded.Error["requestId"].(string); got != fixedTestRequestID {
				t.Fatalf("error.requestId = %q, want %q", got, fixedTestRequestID)
			}

			rawDetails, hasDetails := decoded.Error["details"]
			if hasDetails != tc.wantHasDetail {
				t.Fatalf("details present = %v, want %v; body=%s", hasDetails, tc.wantHasDetail, rec.Body.String())
			}
			if tc.wantHasDetail {
				detailMap, ok := rawDetails.(map[string]any)
				if !ok {
					t.Fatalf("details = %#v, want object", rawDetails)
				}
				if len(detailMap) != len(details) {
					t.Fatalf("details = %#v, want %d keys", detailMap, len(details))
				}
				for key, want := range details {
					if got := detailMap[key]; got != want {
						t.Fatalf("details[%q] = %#v, want %q", key, got, want)
					}
				}
			}
			if strings.Contains(rec.Body.String(), "text/html") {
				t.Fatalf("error body must never contain HTML: %s", rec.Body.String())
			}
		})
	}
}

func TestWriteGeneratesRequestIDWithoutMiddleware(t *testing.T) {
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	req.Header.Set(RequestIDHeader, "client-supplied-id")

	Write(rec, req, StatusNotFound, NotFound())

	headerID := rec.Header().Get(RequestIDHeader)
	if headerID == "" || headerID == "client-supplied-id" || len(headerID) != 32 {
		t.Fatalf("generated X-Request-ID = %q, want 32 hex chars", headerID)
	}
	_, decoded := decodeEnvelope(t, rec.Body.Bytes())
	if got := decoded.Error["requestId"]; got != headerID {
		t.Fatalf("body requestId = %#v, header = %q", got, headerID)
	}
}

func TestWriteDoesNotMutateCallerEnvelope(t *testing.T) {
	envelope := Validation(map[string]string{"email": "Email tidak valid."})
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/test", nil)
	req = req.WithContext(WithRequestID(req.Context(), fixedTestRequestID))

	Write(rec, req, StatusValidationError, envelope)

	if envelope.Error.RequestID != "" {
		t.Fatalf("Write mutated caller requestId: %q", envelope.Error.RequestID)
	}
	if got := envelope.Error.Details["email"]; got != "Email tidak valid." {
		t.Fatalf("Write mutated caller details: %q", got)
	}
}

func TestWriteWithNilRequestStillProducesValidJSON(t *testing.T) {
	rec := httptest.NewRecorder()
	Write(rec, nil, StatusUnauthenticated, Unauthenticated())

	if rec.Code != StatusUnauthenticated {
		t.Fatalf("status = %d, want %d", rec.Code, StatusUnauthenticated)
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	_, decoded := decodeEnvelope(t, rec.Body.Bytes())
	if decoded.Error["code"] != CodeUnauthenticated {
		t.Fatalf("code = %#v, want %q", decoded.Error["code"], CodeUnauthenticated)
	}
	if got, _ := decoded.Error["requestId"].(string); got == "" {
		t.Fatal("generated requestId must be non-empty")
	}
}
