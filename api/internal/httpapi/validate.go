package httpapi

import (
	"strings"
	"unicode/utf8"

	"peo.local/app/internal/apierror"
)

// Safe validation detail messages used by the generic field rule helper.
const (
	messageFieldRequired = "Kolom wajib diisi."
	messageEmailInvalid  = "Email tidak valid."
	messageFieldTooShort = "Nilai terlalu pendek."
	messageFieldTooLong  = "Nilai terlalu panjang."
)

// Supported FieldRule format names.
const (
	FormatEmail = "email"
)

// FieldRule describes a single input field validation rule.
//
// Checks run in a deterministic order per rule: required, format, min runes,
// max runes. At most one safe message per field is emitted.
type FieldRule struct {
	Field    string
	Value    string
	Required bool
	Trim     bool
	MinRunes int
	MaxRunes int
	Format   string
}

// Validate evaluates rules in order and returns nil when every rule passes. On
// failure it returns a 400 VALIDATION_ERROR whose details map contains one safe
// message per invalid field in rule order. Input values are never included in
// details.
func Validate(rules []FieldRule) *apierror.APIError {
	details := make(map[string]string)
	for _, rule := range rules {
		if _, already := details[rule.Field]; already {
			continue
		}
		value := rule.Value
		if rule.Trim {
			value = strings.TrimSpace(value)
		}

		// Required check first.
		if rule.Required && value == "" {
			details[rule.Field] = messageFieldRequired
			continue
		}

		// Optional fields left empty skip format and length checks.
		if value == "" {
			continue
		}

		// Format check second.
		if rule.Format == FormatEmail && !isValidEmail(value) {
			details[rule.Field] = messageEmailInvalid
			continue
		}

		// Min length check third.
		runeCount := utf8.RuneCountInString(value)
		if rule.MinRunes > 0 && runeCount < rule.MinRunes {
			details[rule.Field] = messageFieldTooShort
			continue
		}

		// Max length check last.
		if rule.MaxRunes > 0 && runeCount > rule.MaxRunes {
			details[rule.Field] = messageFieldTooLong
			continue
		}
	}

	if len(details) == 0 {
		return nil
	}
	return apierror.ValidationError(details)
}

const (
	maxEmailLength      = 254
	maxEmailLocalLength = 64
)

// IsValidEmail reports whether value is a syntactically valid ASCII email
// address within the 254-byte limit.
func IsValidEmail(value string) bool {
	return isValidEmail(value)
}

// isValidEmail performs a minimal email shape check: a single @, a non-empty
// dot-atom local part, and a dotted domain made of valid labels, within
// reasonable length bounds. It accepts ASCII only and requires no surrounding
// whitespace.
func isValidEmail(value string) bool {
	if value == "" || len(value) > maxEmailLength {
		return false
	}
	for i := 0; i < len(value); i++ {
		c := value[i]
		if c <= ' ' || c >= 0x7f {
			return false
		}
	}

	at := strings.IndexByte(value, '@')
	if at <= 0 || at == len(value)-1 || strings.IndexByte(value[at+1:], '@') >= 0 {
		return false
	}
	local := value[:at]
	domain := value[at+1:]
	if len(local) > maxEmailLocalLength || len(domain) > 253 {
		return false
	}

	if local[0] == '.' || local[len(local)-1] == '.' || strings.Contains(local, "..") {
		return false
	}
	for i := 0; i < len(local); i++ {
		if !isEmailLocalByte(local[i]) {
			return false
		}
	}

	labels := strings.Split(domain, ".")
	if len(labels) < 2 {
		return false
	}
	for _, label := range labels {
		if len(label) == 0 || len(label) > 63 {
			return false
		}
		if !isAlphaNumeric(label[0]) || !isAlphaNumeric(label[len(label)-1]) {
			return false
		}
		for i := 1; i < len(label)-1; i++ {
			c := label[i]
			if !isAlphaNumeric(c) && c != '-' {
				return false
			}
		}
	}
	// Require the top-level label to be at least two letters or digits.
	last := labels[len(labels)-1]
	return len(last) >= 2
}

func isEmailLocalByte(c byte) bool {
	if isAlphaNumeric(c) {
		return true
	}
	switch c {
	case '.', '!', '#', '$', '%', '&', '\'', '*', '+', '-', '/', '=', '?', '^', '_', '`', '{', '|', '}', '~':
		return true
	default:
		return false
	}
}

func isAlphaNumeric(c byte) bool {
	return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
}
