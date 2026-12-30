package notes

import (
	"strings"
	"unicode/utf8"

	"peo.local/app/internal/httpapi"
)

const (
	// MaxSearchQueryRunes is the maximum length of a trimmed search query in
	// Unicode code points.
	MaxSearchQueryRunes = 100

	// FieldQuery is the query parameter name and validation detail field used
	// by GET /api/v1/notes search.
	FieldQuery = "q"
)

// normalizeSearchQuery trims surrounding Unicode whitespace and validates the
// optional list search query. An empty or whitespace-only value returns an
// empty string and no error, selecting the normal list path. Invalid UTF-8,
// NUL characters, and trimmed queries longer than MaxSearchQueryRunes code
// points produce a 400 VALIDATION_ERROR whose detail refers to field "q".
func normalizeSearchQuery(raw string) (string, *httpapi.APIError) {
	if !utf8.ValidString(raw) {
		return "", searchValidationError(DetailCodeInvalidValue, "Query parameter must be valid UTF-8.")
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	if strings.IndexByte(trimmed, 0) >= 0 {
		return "", searchValidationError(DetailCodeInvalidValue, "Query parameter contains invalid characters.")
	}
	if utf8.RuneCountInString(trimmed) > MaxSearchQueryRunes {
		return "", searchValidationError(httpapi.DetailCodeMaxLength, "This field is too long.")
	}
	return trimmed, nil
}

// EscapeLike escapes LIKE wildcard and escape characters in value so that
// backslash, percent, and underscore are treated literally when used with an
// explicit ESCAPE '\' clause. Backslash is escaped first.
func EscapeLike(value string) string {
	var builder strings.Builder
	builder.Grow(len(value))
	for i := 0; i < len(value); i++ {
		switch value[i] {
		case '\\', '%', '_':
			builder.WriteByte('\\')
		}
		builder.WriteByte(value[i])
	}
	return builder.String()
}

// SearchPattern returns a parameterized ILIKE pattern matching query as a
// literal substring with leading and trailing wildcards.
func SearchPattern(query string) string {
	return "%" + EscapeLike(query) + "%"
}

func searchValidationError(code, message string) *httpapi.APIError {
	return httpapi.Validation([]httpapi.ErrorDetail{{
		Field:   FieldQuery,
		Code:    code,
		Message: message,
	}})
}
