// Package auth contains authentication security primitives and shared
// credential validation for registration and login.
package auth

import (
	"strings"
	"unicode/utf8"

	"peo.local/app/internal/apierror"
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

// Safe validation detail messages. Raw input values are never echoed.
const (
	messageEmailRequired    = "Email wajib diisi."
	messageEmailInvalid     = "Email tidak valid."
	messagePasswordRequired = "Password wajib diisi."
	messagePasswordTooShort = "Password minimal 8 karakter."
	messagePasswordTooLong  = "Password terlalu panjang."
)

// NormalizeEmail trims surrounding whitespace and lowercases the address before
// any validation, storage, or lookup.
func NormalizeEmail(raw string) string {
	return strings.ToLower(strings.TrimSpace(raw))
}

// ValidateEmail normalizes raw and validates the resulting address. It returns
// the normalized address on success or a 400 validation error without echoing
// the input value.
func ValidateEmail(raw string) (string, *apierror.APIError) {
	normalized := NormalizeEmail(raw)
	if message := emailDetail(normalized); message != "" {
		return "", apierror.ValidationError(map[string]string{FieldEmail: message})
	}
	return normalized, nil
}

// ValidatePassword validates a password without trimming it. Passwords must be
// 8 to 1024 Unicode code points and at most 4096 bytes.
func ValidatePassword(password string) *apierror.APIError {
	if message := passwordDetail(password); message != "" {
		return apierror.ValidationError(map[string]string{FieldPassword: message})
	}
	return nil
}

// ValidateCredentials validates and normalizes registration or login
// credentials. On success it returns the normalized email and nil error. On
// failure it returns a 400 validation error with one safe message per invalid
// field; input values are never echoed.
func ValidateCredentials(email, password string) (string, *apierror.APIError) {
	normalized := NormalizeEmail(email)
	details := make(map[string]string)
	if message := emailDetail(normalized); message != "" {
		details[FieldEmail] = message
	}
	if message := passwordDetail(password); message != "" {
		details[FieldPassword] = message
	}
	if len(details) > 0 {
		return "", apierror.ValidationError(details)
	}
	return normalized, nil
}

func emailDetail(normalized string) string {
	switch {
	case normalized == "":
		return messageEmailRequired
	case len(normalized) > MaxEmailBytes || !httpapi.IsValidEmail(normalized):
		return messageEmailInvalid
	default:
		return ""
	}
}

func passwordDetail(password string) string {
	if password == "" {
		return messagePasswordRequired
	}
	runeCount := utf8.RuneCountInString(password)
	if runeCount < MinPasswordRunes {
		return messagePasswordTooShort
	}
	if runeCount > MaxPasswordRunes || len(password) > MaxPasswordBytes {
		return messagePasswordTooLong
	}
	return ""
}
