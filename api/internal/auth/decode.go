package auth

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"reflect"
	"strings"

	"peo.local/app/internal/httpapi"
)

// MaxJSONBodyBytes is the maximum accepted HTTP JSON body size (16 KiB) for
// authentication endpoints. It is shared by registration and login.
const MaxJSONBodyBytes = 16 * 1024

// Stable validation detail codes produced by the strict auth JSON decoder.
const (
	DetailCodeInvalidJSON  = "invalid_json"
	DetailCodeInvalidType  = "invalid_type"
	DetailCodeUnknownField = "unknown_field"
)

// CredentialsRequest is the JSON body shape shared by registration and login.
type CredentialsRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

// DecodeCredentialsRequest strictly decodes the shared auth credentials body.
// The same decoder is reused by the login endpoint.
func DecodeCredentialsRequest(r *http.Request) (CredentialsRequest, *httpapi.APIError) {
	var req CredentialsRequest
	if apiErr := DecodeJSONObject(r, &req); apiErr != nil {
		return CredentialsRequest{}, apiErr
	}
	return req, nil
}

// DecodeJSONObject reads at most MaxJSONBodyBytes from r.Body and strictly
// decodes exactly one JSON object into dst (which must be a pointer to a struct
// with JSON tags). Unknown fields, wrong field types, malformed JSON, multiple
// JSON values, and oversized bodies produce a 400 VALIDATION_ERROR whose
// details never echo input values or credentials.
func DecodeJSONObject(r *http.Request, dst any) *httpapi.APIError {
	if r == nil || r.Body == nil {
		return decodeValidationError("body", DetailCodeInvalidJSON, "Request body must be a JSON object.")
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, MaxJSONBodyBytes+1))
	if err != nil {
		return decodeValidationError("body", DetailCodeInvalidJSON, "Request body could not be read.")
	}
	if len(body) > MaxJSONBodyBytes {
		return decodeValidationError("body", httpapi.DetailCodeMaxLength, "Request body is too large.")
	}

	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return decodeValidationError("body", DetailCodeInvalidJSON, "Request body must be a JSON object.")
	}
	if keyErr := validateExactJSONObjectKeys(trimmed, dst); keyErr != nil {
		return keyErr
	}

	decoder := json.NewDecoder(bytes.NewReader(trimmed))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dst); err != nil {
		return mapDecodeError(err)
	}

	var extra json.RawMessage
	if err := decoder.Decode(&extra); err != io.EOF {
		return decodeValidationError("body", DetailCodeInvalidJSON, "Request body must contain exactly one JSON object.")
	}
	return nil
}

// validateExactJSONObjectKeys walks the top-level object once to reject
// duplicate keys, unknown fields, and field names that differ only by case from
// the struct's JSON tags. The standard decoder alone matches field names
// case-insensitively and silently keeps the last duplicate key.
func validateExactJSONObjectKeys(body []byte, dst any) *httpapi.APIError {
	allowed, err := allowedJSONFieldNames(dst)
	if err != nil {
		return decodeValidationError("body", DetailCodeInvalidJSON, "Request body must be a JSON object.")
	}

	decoder := json.NewDecoder(bytes.NewReader(body))
	token, err := decoder.Token()
	if err != nil {
		return mapDecodeError(err)
	}
	if delim, ok := token.(json.Delim); !ok || delim != '{' {
		return decodeValidationError("body", DetailCodeInvalidJSON, "Request body must be a JSON object.")
	}

	seen := make(map[string]struct{})
	for decoder.More() {
		keyToken, err := decoder.Token()
		if err != nil {
			return mapDecodeError(err)
		}
		key, ok := keyToken.(string)
		if !ok {
			return decodeValidationError("body", DetailCodeInvalidJSON, "Request body must be a JSON object.")
		}
		if _, duplicate := seen[key]; duplicate {
			return decodeValidationError("body", DetailCodeInvalidJSON, "Request body must not contain duplicate fields.")
		}
		seen[key] = struct{}{}
		if _, ok := allowed[key]; !ok {
			return decodeValidationError("body", DetailCodeUnknownField, "Request body contains unknown fields.")
		}
		var value json.RawMessage
		if err := decoder.Decode(&value); err != nil {
			return mapDecodeError(err)
		}
	}

	closing, err := decoder.Token()
	if err != nil {
		return mapDecodeError(err)
	}
	if delim, ok := closing.(json.Delim); !ok || delim != '}' {
		return decodeValidationError("body", DetailCodeInvalidJSON, "Request body must be a JSON object.")
	}
	if _, err := decoder.Token(); err != io.EOF {
		if err == nil {
			return decodeValidationError("body", DetailCodeInvalidJSON, "Request body must contain exactly one JSON object.")
		}
		return mapDecodeError(err)
	}
	return nil
}

func allowedJSONFieldNames(dst any) (map[string]struct{}, error) {
	if dst == nil {
		return nil, errors.New("nil JSON destination")
	}
	typ := reflect.TypeOf(dst)
	if typ.Kind() != reflect.Pointer || typ.Elem().Kind() != reflect.Struct {
		return nil, errors.New("JSON destination must be a pointer to a struct")
	}
	typ = typ.Elem()
	allowed := make(map[string]struct{}, typ.NumField())
	for i := 0; i < typ.NumField(); i++ {
		field := typ.Field(i)
		if field.PkgPath != "" {
			continue
		}
		name := strings.Split(field.Tag.Get("json"), ",")[0]
		if name == "-" {
			continue
		}
		if name == "" {
			name = field.Name
		}
		allowed[name] = struct{}{}
	}
	return allowed, nil
}

func mapDecodeError(err error) *httpapi.APIError {
	var typeErr *json.UnmarshalTypeError
	if errors.As(err, &typeErr) {
		field := "body"
		name := typeErr.Field
		if idx := strings.LastIndex(name, "."); idx >= 0 {
			name = name[idx+1:]
		}
		switch strings.ToLower(name) {
		case FieldEmail:
			field = FieldEmail
		case FieldPassword:
			field = FieldPassword
		}
		return decodeValidationError(field, DetailCodeInvalidType, "Field has an invalid type.")
	}

	var syntaxErr *json.SyntaxError
	if errors.As(err, &syntaxErr) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF) {
		return decodeValidationError("body", DetailCodeInvalidJSON, "Request body must be valid JSON.")
	}

	if strings.Contains(err.Error(), "unknown field") {
		return decodeValidationError("body", DetailCodeUnknownField, "Request body contains unknown fields.")
	}

	return decodeValidationError("body", DetailCodeInvalidJSON, "Request body must be valid JSON.")
}

func decodeValidationError(field, code, message string) *httpapi.APIError {
	return httpapi.Validation([]httpapi.ErrorDetail{{
		Field:   field,
		Code:    code,
		Message: message,
	}})
}
