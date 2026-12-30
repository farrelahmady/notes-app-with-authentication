package notes

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"peo.local/app/internal/httpapi"
)

// Validation detail codes produced by the notes request decoder. Values of
// invalid input are never echoed in details.
const (
	DetailCodeInvalidJSON  = "invalid_json"
	DetailCodeInvalidType  = "invalid_type"
	DetailCodeInvalidValue = "invalid_value"
)

// Request field names used in validation details.
const (
	FieldBody    = "body"
	FieldTitle   = "title"
	FieldContent = "content"
)

type noteRequest struct {
	Title   *string `json:"title"`
	Content *string `json:"content"`
}

type noteInput struct {
	Title   string
	Content string
}

// decodeNoteRequest reads exactly one JSON object from the request body. Pointer
// fields distinguish a missing or null field from an empty string, and unknown
// fields (including id and user_id) are ignored so clients cannot attempt mass
// assignment. Malformed JSON, trailing data, arrays, primitives, null bodies,
// wrong field types, blank titles, and NUL characters all produce a 400
// VALIDATION_ERROR without touching persistence.
func decodeNoteRequest(r *http.Request) (noteInput, *httpapi.APIError) {
	if r == nil || r.Body == nil {
		return noteInput{}, noteValidationError(FieldBody, DetailCodeInvalidJSON, "Request body must be a JSON object.")
	}
	body, err := io.ReadAll(r.Body)
	if err != nil {
		return noteInput{}, noteValidationError(FieldBody, DetailCodeInvalidJSON, "Request body could not be read.")
	}

	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return noteInput{}, noteValidationError(FieldBody, DetailCodeInvalidJSON, "Request body must be a JSON object.")
	}

	var payload noteRequest
	decoder := json.NewDecoder(bytes.NewReader(trimmed))
	if err := decoder.Decode(&payload); err != nil {
		return noteInput{}, mapNoteDecodeError(err)
	}

	var trailing json.RawMessage
	if err := decoder.Decode(&trailing); err != io.EOF {
		return noteInput{}, noteValidationError(FieldBody, DetailCodeInvalidJSON, "Request body must contain exactly one JSON object.")
	}

	return validateNoteRequest(payload)
}

func mapNoteDecodeError(err error) *httpapi.APIError {
	var typeErr *json.UnmarshalTypeError
	if errors.As(err, &typeErr) {
		field := FieldBody
		switch typeErr.Field {
		case FieldTitle:
			field = FieldTitle
		case FieldContent:
			field = FieldContent
		}
		return noteValidationError(field, DetailCodeInvalidType, "Field has an invalid type.")
	}
	return noteValidationError(FieldBody, DetailCodeInvalidJSON, "Request body must be valid JSON.")
}

func validateNoteRequest(payload noteRequest) (noteInput, *httpapi.APIError) {
	var details []httpapi.ErrorDetail
	var input noteInput

	if payload.Title == nil {
		details = append(details, requiredDetail(FieldTitle))
	} else {
		title := strings.TrimSpace(*payload.Title)
		switch {
		case title == "":
			details = append(details, requiredDetail(FieldTitle))
		case strings.IndexByte(title, 0) >= 0:
			details = append(details, httpapi.ErrorDetail{
				Field:   FieldTitle,
				Code:    DetailCodeInvalidValue,
				Message: "Field contains invalid characters.",
			})
		default:
			input.Title = title
		}
	}

	if payload.Content == nil {
		details = append(details, requiredDetail(FieldContent))
	} else if strings.IndexByte(*payload.Content, 0) >= 0 {
		details = append(details, httpapi.ErrorDetail{
			Field:   FieldContent,
			Code:    DetailCodeInvalidValue,
			Message: "Field contains invalid characters.",
		})
	} else {
		// Content is stored verbatim; only title is trimmed.
		input.Content = *payload.Content
	}

	if len(details) > 0 {
		return noteInput{}, httpapi.Validation(details)
	}
	return input, nil
}

func requiredDetail(field string) httpapi.ErrorDetail {
	return httpapi.ErrorDetail{
		Field:   field,
		Code:    httpapi.DetailCodeRequired,
		Message: "This field is required.",
	}
}

func noteValidationError(field, code, message string) *httpapi.APIError {
	return httpapi.Validation([]httpapi.ErrorDetail{{
		Field:   field,
		Code:    code,
		Message: message,
	}})
}
