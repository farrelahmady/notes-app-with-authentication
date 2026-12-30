// Package auth contains authentication security primitives and shared
// credential validation for registration and login.
package auth

import (
	"strings"
	"unicode/utf8"

	"peo.local/app/internal/httpapi"
)

// Field names used in validation error details.
const (
	FieldEmail    = "email"
	FieldPassword = "password"
)

// Credential bounds from the API contract and technical design.
const (
	MaxEmailBytes    = 254
	MinPasswordRunes = 8
	MaxPasswordRunes = 1024
	MaxPasswordBytes = 4096
)

// NormalizeEmail trims surrounding whitespace and lowercases the address before
// any validation, storage, or lookup.
func NormalizeEmail(raw string) string {
	return strings.ToLower(strings.TrimSpace(raw))
}

// ValidateEmail normalizes raw and validates the resulting address. It returns
// the normalized address on success or a 400 validation error without echoing
// the input value.
func ValidateEmail(raw string) (string, *httpapi.APIError) {
	normalized := NormalizeEmail(raw)
	detail := emailDetail(normalized)
	if detail != nil {
		return "", httpapi.Validation([]httpapi.ErrorDetail{*detail})
	}
	return normalized, nil
}

// ValidatePassword validates a password without trimming it. Passwords must be
// 8 to 1024 Unicode code points and at most 4096 bytes.
func ValidatePassword(password string) *httpapi.APIError {
	detail := passwordDetail(password)
	if detail == nil {
		return nil
	}
	return httpapi.Validation([]httpapi.ErrorDetail{*detail})
}

// ValidateCredentials validates and normalizes registration or login
// credentials. On success it returns the normalized email and nil error. On
// failure it returns a 400 validation error with one detail per invalid field
// in email, password order; input values are never echoed.
func ValidateCredentials(email, password string) (string, *httpapi.APIError) {
	normalized := NormalizeEmail(email)

	var details []httpapi.ErrorDetail
	if detail := emailDetail(normalized); detail != nil {
		details = append(details, *detail)
	}
	if detail := passwordDetail(password); detail != nil {
		details = append(details, *detail)
	}
	if len(details) > 0 {
		return "", httpapi.Validation(details)
	}
	return normalized, nil
}

func emailDetail(normalized string) *httpapi.ErrorDetail {
	switch {
	case normalized == "":
		return &httpapi.ErrorDetail{
			Field:   FieldEmail,
			Code:    httpapi.DetailCodeRequired,
			Message: "This field is required.",
		}
	case len(normalized) > MaxEmailBytes || !httpapi.IsValidEmail(normalized):
		return &httpapi.ErrorDetail{
			Field:   FieldEmail,
			Code:    httpapi.DetailCodeInvalidEmail,
			Message: "Email is invalid.",
		}
	default:
		return nil
	}
}

func passwordDetail(password string) *httpapi.ErrorDetail {
	if password == "" {
		return &httpapi.ErrorDetail{
			Field:   FieldPassword,
			Code:    httpapi.DetailCodeRequired,
			Message: "This field is required.",
		}
	}
	runeCount := utf8.RuneCountInString(password)
	if runeCount < MinPasswordRunes {
		return &httpapi.ErrorDetail{
			Field:   FieldPassword,
			Code:    httpapi.DetailCodeMinLength,
			Message: "Password is too short.",
		}
	}
	if runeCount > MaxPasswordRunes || len(password) > MaxPasswordBytes {
		return &httpapi.ErrorDetail{
			Field:   FieldPassword,
			Code:    httpapi.DetailCodeMaxLength,
			Message: "Password is too long.",
		}
	}
	return nil
}
