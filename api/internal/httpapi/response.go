package httpapi

import (
	"encoding/json"
	"net/http"
)

type successEnvelope struct {
	Data any         `json:"data"`
	Meta successMeta `json:"meta"`
}

type successMeta struct {
	RequestID string `json:"requestId"`
}

// WriteSuccess writes the Core Standard success envelope
// {"data": ..., "meta": {"requestId": ...}} with Content-Type
// application/json and the given status code. When called without the
// RequestID middleware it generates a request ID once for the response,
// mirroring WriteError.
func WriteSuccess(w http.ResponseWriter, r *http.Request, status int, data any) {
	requestID := RequestIDFromContext(r.Context())
	if requestID == "" {
		requestID = newRequestID()
	}
	w.Header().Set(RequestIDHeader, requestID)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(successEnvelope{
		Data: data,
		Meta: successMeta{RequestID: requestID},
	})
}
