// Package httpapi provides the shared HTTP error contract, middleware, and
// router wiring used by the API server.
package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
)

// Stable machine-readable error codes from the API contract.
const (
	CodeValidationError    = "VALIDATION_ERROR"
	CodeInvalidCredentials = "INVALID_CREDENTIALS"
	CodeUnauthorized       = "UNAUTHENTICATED"
	// CodeUnauthenticated is retained as a compatibility alias for
	// CodeUnauthorized.
	CodeUnauthenticated    = CodeUnauthorized
	CodeNotFound           = "NOT_FOUND"
	CodeEmailAlreadyExists = "EMAIL_ALREADY_EXISTS"
	// CodeConflict is retained as a compatibility alias for EmailConflict.
	CodeConflict         = CodeEmailAlreadyExists
	CodeInternalError    = "INTERNAL_ERROR"
	CodeMethodNotAllowed = "method_not_allowed"
)

// Canonical error messages from the API contract.
const (
	MessageValidationError    = "Validation failed."
	MessageInvalidCredentials = "Invalid email or password."
	MessageUnauthorized       = "Authentication required"
	// MessageUnauthenticated is retained as a compatibility alias for
	// MessageUnauthorized.
	MessageUnauthenticated  = MessageUnauthorized
	MessageNotFound         = "Resource not found."
	MessageConflict         = "Email is already registered."
	MessageInternalError    = "Internal server error."
	MessageMethodNotAllowed = "Method not allowed."
)

// ErrorDetail describes a single validation failure without echoing input
// values.
type ErrorDetail struct {
	Field   string `json:"field"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

// APIError is the canonical representation of an API error response.
type APIError struct {
	Status  int
	Code    string
	Message string
	Details []ErrorDetail
	cause   error
}

func (e *APIError) Error() string {
	if e == nil {
		return ""
	}
	if e.cause != nil {
		return fmt.Sprintf("%s (%d): %s: %v", e.Code, e.Status, e.Message, e.cause)
	}
	return fmt.Sprintf("%s (%d): %s", e.Code, e.Status, e.Message)
}

// Unwrap exposes the internal cause for errors.Is/errors.As without exposing it
// in HTTP responses.
func (e *APIError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.cause
}

// Cause returns the internal cause of an error for internal logging.
func (e *APIError) Cause() error {
	if e == nil {
		return nil
	}
	return e.cause
}

type errorEnvelope struct {
	Error errorBody `json:"error"`
}

type errorBody struct {
	Code      string         `json:"code"`
	Message   string         `json:"message"`
	Details   *[]ErrorDetail `json:"details,omitempty"`
	RequestID string         `json:"requestId"`
}

// Validation returns a 400 VALIDATION_ERROR with per-field details.
func Validation(details []ErrorDetail) *APIError {
	copied := make([]ErrorDetail, len(details))
	copy(copied, details)
	return &APIError{
		Status:  http.StatusBadRequest,
		Code:    CodeValidationError,
		Message: MessageValidationError,
		Details: copied,
	}
}

// InvalidCredentials returns the generic 401 INVALID_CREDENTIALS error used by
// login. Unknown emails and wrong passwords intentionally produce the same
// code and message with no details.
func InvalidCredentials() *APIError {
	return &APIError{
		Status:  http.StatusUnauthorized,
		Code:    CodeInvalidCredentials,
		Message: MessageInvalidCredentials,
	}
}

// Unauthenticated returns the generic 401 UNAUTHENTICATED error used for
// missing and invalid sessions. Missing, malformed, unknown, revoked, and
// expired sessions intentionally produce the same code, message, and no
// details.
func Unauthenticated() *APIError {
	return &APIError{
		Status:  http.StatusUnauthorized,
		Code:    CodeUnauthorized,
		Message: MessageUnauthorized,
	}
}

// NotFound returns a 404 NOT_FOUND error. It deliberately accepts no resource
// identifier or reason so missing resources and resources owned by another user
// are indistinguishable.
func NotFound() *APIError {
	return &APIError{
		Status:  http.StatusNotFound,
		Code:    CodeNotFound,
		Message: MessageNotFound,
	}
}

// EmailConflict returns the canonical 409 EMAIL_ALREADY_EXISTS response for
// duplicate email registration.
func EmailConflict() *APIError {
	return &APIError{
		Status:  http.StatusConflict,
		Code:    CodeEmailAlreadyExists,
		Message: MessageConflict,
	}
}

// Internal returns a generic 500 error. The cause is retained only for internal
// logging and is never written to the response body.
func Internal(cause error) *APIError {
	return &APIError{
		Status:  http.StatusInternalServerError,
		Code:    CodeInternalError,
		Message: MessageInternalError,
		cause:   cause,
	}
}

// MethodNotAllowed returns the canonical 405 error for router method fallbacks.
func MethodNotAllowed() *APIError {
	return &APIError{
		Status:  http.StatusMethodNotAllowed,
		Code:    CodeMethodNotAllowed,
		Message: MessageMethodNotAllowed,
	}
}

func asAPIError(err error) *APIError {
	if err == nil {
		return Internal(nil)
	}
	var apiErr *APIError
	if errors.As(err, &apiErr) && apiErr != nil {
		if apiErr.Status < 400 || apiErr.Status > 599 || apiErr.Code == "" || apiErr.Message == "" {
			return Internal(apiErr)
		}
		return apiErr
	}
	return Internal(err)
}

// WriteError is the single path for writing API error responses. It always
// writes Content-Type application/json and a consistent error envelope whose
// requestId matches the X-Request-ID response header. When called without the
// RequestID middleware it generates a request ID once for the response.
func WriteError(w http.ResponseWriter, r *http.Request, err error) {
	requestID := RequestIDFromContext(r.Context())
	if requestID == "" {
		requestID = newRequestID()
		r = r.WithContext(WithRequestID(r.Context(), requestID))
	}
	w.Header().Set(RequestIDHeader, requestID)

	apiErr := asAPIError(err)
	if apiErr.Status >= http.StatusInternalServerError {
		cause := apiErr.Cause()
		if cause == nil {
			cause = err
		}
		log.Printf("request_id=%s status=%d code=%s internal error: %v", requestID, apiErr.Status, apiErr.Code, cause)
	}

	body := errorBody{
		Code:      apiErr.Code,
		Message:   apiErr.Message,
		RequestID: requestID,
	}
	if apiErr.Details != nil {
		details := make([]ErrorDetail, len(apiErr.Details))
		copy(details, apiErr.Details)
		body.Details = &details
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(apiErr.Status)
	_ = json.NewEncoder(w).Encode(errorEnvelope{Error: body})
}
