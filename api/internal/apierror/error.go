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
	"errors"
	"log"
	"net/http"
)

// Stable machine-readable error codes from the API contract.
const (
	CodeValidationError    = "VALIDATION_ERROR"
	CodeUnauthenticated    = "UNAUTHENTICATED"
	CodeInvalidCredentials = "INVALID_CREDENTIALS"
	CodeNotFound           = "NOT_FOUND"
	CodeEmailAlreadyExists = "EMAIL_ALREADY_EXISTS"
	CodeInternalError      = "INTERNAL_ERROR"
	CodeMethodNotAllowed   = "method_not_allowed"
)

// Canonical error messages from the API contract.
const (
	MessageValidationError    = "Input tidak valid."
	MessageUnauthenticated    = "Sesi tidak valid atau telah berakhir."
	MessageInvalidCredentials = "Email atau password salah."
	MessageNotFound           = "Data tidak ditemukan."
	MessageEmailAlreadyExists = "Email sudah terdaftar."
	MessageInternalError      = "Internal server error."
	MessageMethodNotAllowed   = "Method not allowed."
)

// HTTP status codes associated with the canonical error constructors.
const (
	StatusValidationError    = http.StatusBadRequest
	StatusUnauthenticated    = http.StatusUnauthorized
	StatusInvalidCredentials = http.StatusUnauthorized
	StatusNotFound           = http.StatusNotFound
	StatusEmailAlreadyExists = http.StatusConflict
	StatusInternalError      = http.StatusInternalServerError
	StatusMethodNotAllowed   = http.StatusMethodNotAllowed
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

// ValidationError wraps Validation in the internal APIError carrier so
// services and handlers can propagate the canonical 400 response.
func ValidationError(details map[string]string) *APIError {
	return &APIError{Status: StatusValidationError, Envelope: Validation(details)}
}

// UnauthenticatedError wraps Unauthenticated in the APIError carrier.
func UnauthenticatedError() *APIError {
	return &APIError{Status: StatusUnauthenticated, Envelope: Unauthenticated()}
}

// InvalidCredentialsError wraps InvalidCredentials in the APIError carrier.
func InvalidCredentialsError() *APIError {
	return &APIError{Status: StatusInvalidCredentials, Envelope: InvalidCredentials()}
}

// NotFoundError wraps NotFound in the APIError carrier.
func NotFoundError() *APIError {
	return &APIError{Status: StatusNotFound, Envelope: NotFound()}
}

// EmailAlreadyExistsError wraps EmailAlreadyExists in the APIError carrier.
func EmailAlreadyExistsError() *APIError {
	return &APIError{Status: StatusEmailAlreadyExists, Envelope: EmailAlreadyExists()}
}

// InternalError returns the generic 500 error. The cause is retained only for
// server-side logging and is never written to the response body.
func InternalError(cause error) *APIError {
	return &APIError{
		Status: StatusInternalError,
		Envelope: ErrorEnvelope{Error: ErrorBody{
			Code:    CodeInternalError,
			Message: MessageInternalError,
		}},
		cause: cause,
	}
}

// MethodNotAllowedError returns the canonical 405 envelope used by the router
// method fallback.
func MethodNotAllowedError() *APIError {
	return &APIError{
		Status: StatusMethodNotAllowed,
		Envelope: ErrorEnvelope{Error: ErrorBody{
			Code:    CodeMethodNotAllowed,
			Message: MessageMethodNotAllowed,
		}},
	}
}

// WriteError is the single path for propagating typed internal errors to an
// HTTP response. Internal causes are logged with the request ID; the response
// body only ever contains the safe canonical envelope.
func WriteError(w http.ResponseWriter, r *http.Request, err error) {
	apiErr := asAPIError(err)
	requestID := EnsureRequestID(r)
	if r != nil {
		r = r.WithContext(WithRequestID(r.Context(), requestID))
	}
	if apiErr.Status >= http.StatusInternalServerError {
		log.Printf(
			"request_id=%s status=%d code=%s internal error: %v",
			requestID,
			apiErr.Status,
			apiErr.Envelope.Error.Code,
			apiErr.Cause(),
		)
	}
	Write(w, r, apiErr.Status, apiErr.Envelope)
}

func asAPIError(err error) *APIError {
	if err == nil {
		return InternalError(errors.New("nil error"))
	}
	var apiErr *APIError
	if errors.As(err, &apiErr) && apiErr != nil {
		status := apiErr.Status
		body := apiErr.Envelope.Error
		if status < 400 || status > 599 || body.Code == "" || body.Message == "" {
			return InternalError(apiErr)
		}
		return apiErr
	}
	return InternalError(err)
}

// Write is the single path for writing API error responses. It always sets
// Content-Type to application/json and Cache-Control to no-store, removes
// details for any status other than 400, fills requestId from the request
// context (generating one if the request ID middleware is not installed), and
// mirrors the request ID in the X-Request-ID response header. It never writes
// plain text or HTML.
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
	w.Header().Set("Cache-Control", "no-store")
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
