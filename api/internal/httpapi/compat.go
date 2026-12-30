package httpapi

import "peo.local/app/internal/apierror"

// Deprecated compatibility aliases for the canonical error contract constants.
// New code should import peo.local/app/internal/apierror directly; all values
// come from that single source of truth.
const (
	CodeValidationError    = apierror.CodeValidationError
	CodeInvalidCredentials = apierror.CodeInvalidCredentials
	CodeUnauthorized       = apierror.CodeUnauthenticated
	CodeUnauthenticated    = apierror.CodeUnauthenticated
	CodeNotFound           = apierror.CodeNotFound
	CodeEmailAlreadyExists = apierror.CodeEmailAlreadyExists
	CodeConflict           = apierror.CodeEmailAlreadyExists
	CodeInternalError      = apierror.CodeInternalError
	CodeMethodNotAllowed   = apierror.CodeMethodNotAllowed

	MessageValidationError    = apierror.MessageValidationError
	MessageInvalidCredentials = apierror.MessageInvalidCredentials
	MessageUnauthorized       = apierror.MessageUnauthenticated
	MessageUnauthenticated    = apierror.MessageUnauthenticated
	MessageNotFound           = apierror.MessageNotFound
	MessageConflict           = apierror.MessageEmailAlreadyExists
	MessageInternalError      = apierror.MessageInternalError
	MessageMethodNotAllowed   = apierror.MessageMethodNotAllowed
)
