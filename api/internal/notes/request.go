package notes

import (
	"net/http"
	"strings"

	"peo.local/app/internal/apierror"
)

// Request field names used in validation details.
const (
	FieldBody    = "body"
	FieldTitle   = "title"
	FieldContent = "content"
)

// Safe validation detail messages. Input values are never echoed.
const (
	messageTitleRequired  = "Judul wajib diisi."
	messageTitleInvalid   = "Judul berisi karakter yang tidak valid."
	messageContentNeeded  = "Isi wajib diisi."
	messageContentInvalid = "Isi berisi karakter yang tidak valid."
)

type noteRequest struct {
	Title   *string `json:"title"`
	Content *string `json:"content"`
}

type noteInput struct {
	Title   string
	Content string
}

// decodeNoteRequest reads exactly one JSON object from the request body using
// the centralized apierror decoder with the lenient notes policy. Pointer
// fields distinguish a missing or null field from an empty string. Unknown
// fields (including id and user_id) are ignored so clients cannot attempt mass
// assignment, but top-level keys must match the known field names exactly in
// lowercase: case-mismatched variants such as Title or CONTENT are rejected.
// Wrong Content-Type, malformed JSON, trailing data, arrays, primitives, null
// bodies, oversized bodies, case-mismatched known keys, wrong field types,
// blank titles, and NUL characters all produce a 400 VALIDATION_ERROR without
// touching persistence.
func decodeNoteRequest(r *http.Request) (noteInput, *apierror.APIError) {
	var payload noteRequest
	if err := apierror.DecodeJSON(
		r,
		&payload,
		apierror.WithIgnoreUnknownFields(),
		apierror.WithMaxBodyBytes(apierror.DefaultMaxBodyBytes),
	); err != nil {
		return noteInput{}, err
	}
	return validateNoteRequest(payload)
}

func validateNoteRequest(payload noteRequest) (noteInput, *apierror.APIError) {
	details := make(map[string]string)
	var input noteInput

	if payload.Title == nil {
		details[FieldTitle] = messageTitleRequired
	} else {
		title := strings.TrimSpace(*payload.Title)
		switch {
		case title == "":
			details[FieldTitle] = messageTitleRequired
		case strings.IndexByte(title, 0) >= 0:
			details[FieldTitle] = messageTitleInvalid
		default:
			input.Title = title
		}
	}

	if payload.Content == nil {
		details[FieldContent] = messageContentNeeded
	} else if strings.IndexByte(*payload.Content, 0) >= 0 {
		details[FieldContent] = messageContentInvalid
	} else {
		// Content is stored verbatim; only title is trimmed.
		input.Content = *payload.Content
	}

	if len(details) > 0 {
		return noteInput{}, apierror.ValidationError(details)
	}
	return input, nil
}
