// Package apierror is the single source of truth for API error envelopes,
// canonical error codes and messages, JSON error writing, and strict JSON
// request decoding.
//
// Every error response produced with this package has the shape
//
//	{"error":{"code":"...","message":"...","details":{...},"requestId":"..."}}
//
// with exactly one top-level "error" key. The "details" field is only ever
// populated for 400 VALIDATION_ERROR responses and is a map of field names to
// safe, user-facing messages. Internal causes, Go errors, SQL, and stack traces
// are never serialized into the response body.
package apierror

import (
	"encoding/json"
	"net/http"
)

// Stable machine-readable error codes from the API contract.
const (
	CodeValidationError    = "VALIDATION_ERROR"
	CodeUnauthenticated    = "UNAUTHENTICATED"
	CodeInvalidCredentials = "INVALID_CREDENTIALS"
	CodeNotFound           = "NOT_FOUND"
	CodeEmailAlreadyExists = "EMAIL_ALREADY_EXISTS"
)

// Canonical error messages from the API contract.
const (
	MessageValidationError    = "Input tidak valid."
	MessageUnauthenticated    = "Sesi tidak valid atau telah berakhir."
	MessageInvalidCredentials = "Email atau password salah."
	MessageNotFound           = "Data tidak ditemukan."
	MessageEmailAlreadyExists = "Email sudah terdaftar."
)

// HTTP status codes associated with the canonical error constructors.
const (
	StatusValidationError    = http.StatusBadRequest
	StatusUnauthenticated    = http.StatusUnauthorized
	StatusInvalidCredentials = http.StatusUnauthorized
	StatusNotFound           = http.StatusNotFound
	StatusEmailAlreadyExists = http.StatusConflict
)

// ErrorEnvelope is the complete API error response wrapper. It intentionally
// has a single exported field so the serialized body always contains exactly
// one top-level key: "error".
type ErrorEnvelope struct {
	Error ErrorBody `json:"error"`
}

// ErrorBody is the canonical error object. Details is optional and only
// populated for 400 VALIDATION_ERROR responses; RequestID is optional in the
// envelope and filled from the request context by Write.
type ErrorBody struct {
	Code      string            `json:"code"`
	Message   string            `json:"message"`
	Details   map[string]string `json:"details,omitempty"`
	RequestID string            `json:"requestId,omitempty"`
}

// Validation returns a 400 VALIDATION_ERROR envelope with safe per-field
// details. The input map is copied so callers cannot mutate the envelope after
// construction. Non-400 constructors never populate details.
func Validation(details map[string]string) ErrorEnvelope {
	return ErrorEnvelope{
		Error: ErrorBody{
			Code:    CodeValidationError,
			Message: MessageValidationError,
			Details: cloneDetails(details),
		},
	}
}

// Unauthenticated returns the generic 401 UNAUTHENTICATED envelope used for
// missing, invalid, revoked, or expired sessions on protected endpoints.
func Unauthenticated() ErrorEnvelope {
	return ErrorEnvelope{
		Error: ErrorBody{
			Code:    CodeUnauthenticated,
			Message: MessageUnauthenticated,
		},
	}
}

// InvalidCredentials returns the generic 401 INVALID_CREDENTIALS envelope used
// for login. Unknown emails and wrong passwords intentionally produce the same
// code and message with no details.
func InvalidCredentials() ErrorEnvelope {
	return ErrorEnvelope{
		Error: ErrorBody{
			Code:    CodeInvalidCredentials,
			Message: MessageInvalidCredentials,
		},
	}
}

// NotFound returns the opaque 404 NOT_FOUND envelope. It deliberately accepts
// no resource identifier or reason so missing resources and resources owned by
// another user are indistinguishable.
func NotFound() ErrorEnvelope {
	return ErrorEnvelope{
		Error: ErrorBody{
			Code:    CodeNotFound,
			Message: MessageNotFound,
		},
	}
}

// EmailAlreadyExists returns the canonical 409 EMAIL_ALREADY_EXISTS envelope
// for duplicate email registration.
func EmailAlreadyExists() ErrorEnvelope {
	return ErrorEnvelope{
		Error: ErrorBody{
			Code:    CodeEmailAlreadyExists,
			Message: MessageEmailAlreadyExists,
		},
	}
}

// Write is the single path for writing API error responses. It always sets
// Content-Type to application/json, removes details for any status other than
// 400, fills requestId from the request context (generating one if the request
// ID middleware is not installed), and mirrors the request ID in the
// X-Request-ID response header. It never writes plain text or HTML.
func Write(w http.ResponseWriter, r *http.Request, status int, envelope ErrorEnvelope) {
	requestID := EnsureRequestID(r)

	body := envelope.Error
	body.RequestID = requestID
	if status == http.StatusBadRequest {
		body.Details = cloneDetails(body.Details)
	} else {
		body.Details = nil
	}

	w.Header().Set(RequestIDHeader, requestID)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(ErrorEnvelope{Error: body})
}

func cloneDetails(details map[string]string) map[string]string {
	if len(details) == 0 {
		return nil
	}
	copied := make(map[string]string, len(details))
	for field, message := range details {
		copied[field] = message
	}
	return copied
}
