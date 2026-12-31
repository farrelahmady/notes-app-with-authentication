package apierror

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"reflect"
	"strings"
)

// DefaultMaxBodyBytes bounds JSON request bodies when no explicit limit is
// configured. It matches the pre-existing authentication JSON body limit.
const DefaultMaxBodyBytes int64 = 16 * 1024

// MaxJSONBodyBytes is an alias for DefaultMaxBodyBytes kept for callers that
// migrate from the authentication decoder.
const MaxJSONBodyBytes = DefaultMaxBodyBytes

// Validation detail field keys that do not map to a specific JSON field.
const (
	FieldBody        = "body"
	FieldContentType = "contentType"
)

// UnknownFieldsPolicy controls how the central decoder handles JSON object
// keys that are not present in the destination struct.
type UnknownFieldsPolicy int

const (
	// RejectUnknownFields is the default strict policy. It rejects unknown
	// fields, case-mismatched keys, and duplicate top-level keys, matching the
	// existing strict authentication decoder.
	RejectUnknownFields UnknownFieldsPolicy = iota
	// IgnoreUnknownFields ignores unknown fields, matching the existing notes
	// decoder that intentionally ignores fields such as id and user_id, while
	// still rejecting case-mismatched variants of known fields.
	IgnoreUnknownFields
)

// DecodeOption customizes DecodeJSON behavior.
type DecodeOption func(*decodeConfig)

type decodeConfig struct {
	unknownFields UnknownFieldsPolicy
	maxBodyBytes  int64
}

// WithUnknownFieldsPolicy selects strict or lenient unknown-field handling.
func WithUnknownFieldsPolicy(policy UnknownFieldsPolicy) DecodeOption {
	return func(cfg *decodeConfig) {
		cfg.unknownFields = policy
	}
}

// WithStrictUnknownFields rejects unknown, case-mismatched, and duplicate
// top-level keys. This is the default.
func WithStrictUnknownFields() DecodeOption {
	return WithUnknownFieldsPolicy(RejectUnknownFields)
}

// WithIgnoreUnknownFields ignores unknown fields while still rejecting
// case-mismatched variants of known fields (preserving the notes endpoint
// behavior for fields such as id and user_id).
func WithIgnoreUnknownFields() DecodeOption {
	return WithUnknownFieldsPolicy(IgnoreUnknownFields)
}

// WithMaxBodyBytes sets the maximum accepted request body size. A value <= 0
// disables the limit.
func WithMaxBodyBytes(max int64) DecodeOption {
	return func(cfg *decodeConfig) {
		cfg.maxBodyBytes = max
	}
}

// APIError carries the HTTP status and canonical envelope returned by the
// central decoder. It implements error for internal control flow but its Error
// string must never be written directly to a client response.
type APIError struct {
	Status   int
	Envelope ErrorEnvelope
	cause    error
}

// Error implements the error interface for internal plumbing. Its text is for
// server-side logs and must never be written directly to a client response.
func (e *APIError) Error() string {
	if e == nil {
		return ""
	}
	if e.cause != nil {
		return fmt.Sprintf("%s (%d): %s: %v", e.Envelope.Error.Code, e.Status, e.Envelope.Error.Message, e.cause)
	}
	return fmt.Sprintf("%s (%d): %s", e.Envelope.Error.Code, e.Status, e.Envelope.Error.Message)
}

// Unwrap exposes the internal cause for errors.Is/errors.As without ever
// serializing it into a response body.
func (e *APIError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.cause
}

// Cause returns the internal cause for server-side logging only.
func (e *APIError) Cause() error {
	if e == nil {
		return nil
	}
	return e.cause
}

// DecodeJSON validates the request Content-Type, reads a bounded JSON body, and
// decodes exactly one JSON object into dst.
//
// Content-Type must be application/json (a charset parameter is allowed).
// Wrong Content-Type, empty bodies, malformed JSON, non-object bodies, trailing
// data, oversized bodies, unknown fields in strict mode, and wrong field types
// all produce a 400 VALIDATION_ERROR with safe details keyed by "contentType",
// "body", or the offending field name. Raw Go decoder errors and input values
// are never included in details.
func DecodeJSON(r *http.Request, dst any, opts ...DecodeOption) *APIError {
	cfg := decodeConfig{
		unknownFields: RejectUnknownFields,
		maxBodyBytes:  DefaultMaxBodyBytes,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(&cfg)
		}
	}

	if r == nil {
		return validationError(FieldBody, "Permintaan tidak valid.")
	}
	if !isJSONContentType(r.Header.Get("Content-Type")) {
		return validationError(FieldContentType, "Content-Type harus application/json.")
	}
	if r.Body == nil {
		return validationError(FieldBody, "Body permintaan wajib diisi.")
	}

	body, exceeded, readErr := readBoundedBody(r.Body, cfg.maxBodyBytes)
	if readErr {
		return validationError(FieldBody, "Body permintaan tidak dapat dibaca.")
	}
	if exceeded {
		return validationError(FieldBody, "Body permintaan terlalu besar.")
	}

	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		return validationError(FieldBody, "Body permintaan wajib diisi.")
	}
	if trimmed[0] != '{' {
		return validationError(FieldBody, "Body permintaan harus berupa objek JSON.")
	}

	if keyErr := validateTopLevelJSONObjectKeys(trimmed, dst, cfg.unknownFields); keyErr != nil {
		return keyErr
	}

	decoder := json.NewDecoder(bytes.NewReader(trimmed))
	if cfg.unknownFields == RejectUnknownFields {
		decoder.DisallowUnknownFields()
	}
	if err := decoder.Decode(dst); err != nil {
		return mapDecodeError(err)
	}

	var extra json.RawMessage
	if err := decoder.Decode(&extra); err != io.EOF {
		return validationError(FieldBody, "Body permintaan harus berisi tepat satu objek JSON.")
	}
	return nil
}

// DecodeJSONObject is an alias for DecodeJSON matching the naming of the
// existing authentication decoder.
func DecodeJSONObject(r *http.Request, dst any, opts ...DecodeOption) *APIError {
	return DecodeJSON(r, dst, opts...)
}

func isJSONContentType(raw string) bool {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return false
	}
	mediaType, _, err := mime.ParseMediaType(raw)
	if err != nil {
		return false
	}
	return strings.EqualFold(mediaType, "application/json")
}

// readBoundedBody reads body up to maxBytes. A non-positive maxBytes disables
// the limit. Read failures never expose the underlying error to the client.
func readBoundedBody(body io.Reader, maxBytes int64) (data []byte, exceeded, readErr bool) {
	if maxBytes <= 0 {
		data, err := io.ReadAll(body)
		if err != nil {
			return nil, false, true
		}
		return data, false, false
	}
	data, err := io.ReadAll(io.LimitReader(body, maxBytes+1))
	if err != nil {
		return nil, false, true
	}
	if int64(len(data)) > maxBytes {
		return nil, true, false
	}
	return data, false, false
}

// validateTopLevelJSONObjectKeys walks the top-level object once. In strict
// mode it rejects duplicate keys, unknown fields, and field names that differ
// only by case from the struct's JSON tags. In ignore-unknown-fields mode it
// still ignores unknown fields but rejects case-mismatched variants of known
// fields, because encoding/json alone matches field names case-insensitively
// and silently keeps the last duplicate key.
func validateTopLevelJSONObjectKeys(body []byte, dst any, policy UnknownFieldsPolicy) *APIError {
	allowed, ok := allowedJSONFieldNames(dst)
	if !ok {
		// For non-struct destinations (for example pointers to maps), there is
		// no fixed field set. Let the standard decoder enforce JSON syntax and
		// single-object shape with the configured unknown-field policy.
		return nil
	}

	decoder := json.NewDecoder(bytes.NewReader(body))
	token, err := decoder.Token()
	if err != nil {
		return mapDecodeError(err)
	}
	if delim, ok := token.(json.Delim); !ok || delim != '{' {
		return validationError(FieldBody, "Body permintaan harus berupa objek JSON.")
	}

	seen := make(map[string]struct{})
	for decoder.More() {
		keyToken, err := decoder.Token()
		if err != nil {
			return mapDecodeError(err)
		}
		key, ok := keyToken.(string)
		if !ok {
			return validationError(FieldBody, "Body permintaan harus berupa objek JSON.")
		}
		_, isAllowed := allowed[key]
		if policy == RejectUnknownFields {
			if _, duplicate := seen[key]; duplicate {
				return validationError(FieldBody, "Body permintaan tidak boleh berisi field duplikat.")
			}
			seen[key] = struct{}{}
			if !isAllowed {
				return validationError(FieldBody, "Body permintaan berisi field yang tidak dikenal.")
			}
		} else if !isAllowed && isCaseVariantOfAllowedField(key, allowed) {
			return validationError(FieldBody, "Body permintaan berisi field yang tidak dikenal.")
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
		return validationError(FieldBody, "Body permintaan harus berupa objek JSON.")
	}
	if _, err := decoder.Token(); err != io.EOF {
		if err == nil {
			return validationError(FieldBody, "Body permintaan harus berisi tepat satu objek JSON.")
		}
		return mapDecodeError(err)
	}
	return nil
}

func isCaseVariantOfAllowedField(key string, allowed map[string]struct{}) bool {
	for name := range allowed {
		if strings.EqualFold(key, name) {
			return true
		}
	}
	return false
}

func allowedJSONFieldNames(dst any) (map[string]struct{}, bool) {
	if dst == nil {
		return nil, false
	}
	typ := reflect.TypeOf(dst)
	if typ.Kind() != reflect.Pointer || typ.Elem().Kind() != reflect.Struct {
		return nil, false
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
	return allowed, true
}

func mapDecodeError(err error) *APIError {
	var typeErr *json.UnmarshalTypeError
	if errors.As(err, &typeErr) {
		field := detailFieldFromPath(typeErr.Field)
		return validationError(field, "Tipe data field tidak valid.")
	}

	var syntaxErr *json.SyntaxError
	if errors.As(err, &syntaxErr) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF) {
		return validationError(FieldBody, "Body permintaan harus berisi JSON yang valid.")
	}

	if strings.Contains(err.Error(), "unknown field") {
		return validationError(FieldBody, "Body permintaan berisi field yang tidak dikenal.")
	}
	return validationError(FieldBody, "Body permintaan harus berisi JSON yang valid.")
}

func detailFieldFromPath(path string) string {
	name := path
	if idx := strings.LastIndex(name, "."); idx >= 0 {
		name = name[idx+1:]
	}
	name = strings.TrimSpace(name)
	if name == "" {
		return FieldBody
	}
	return name
}

func validationError(field, message string) *APIError {
	return &APIError{
		Status: StatusValidationError,
		Envelope: Validation(map[string]string{
			field: message,
		}),
	}
}
