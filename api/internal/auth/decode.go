package auth

import (
	"net/http"

	"peo.local/app/internal/apierror"
)

// MaxJSONBodyBytes is the maximum accepted HTTP JSON body size (16 KiB) for
// authentication endpoints. It is shared by registration and login.
const MaxJSONBodyBytes = 16 * 1024

// CredentialsRequest is the JSON body shape shared by registration and login.
type CredentialsRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

// DecodeCredentialsRequest strictly decodes the shared auth credentials body
// through the centralized apierror JSON decoder. Wrong Content-Type, malformed
// or empty bodies, non-object JSON, unknown fields, wrong field types, and
// oversized bodies all produce a 400 VALIDATION_ERROR with safe details.
func DecodeCredentialsRequest(r *http.Request) (CredentialsRequest, *apierror.APIError) {
	var req CredentialsRequest
	if apiErr := DecodeJSONObject(r, &req); apiErr != nil {
		return CredentialsRequest{}, apiErr
	}
	return req, nil
}

// DecodeJSONObject is a thin compatibility wrapper around the centralized
// apierror JSON decoder with the strict unknown-field policy used by auth
// endpoints.
func DecodeJSONObject(r *http.Request, dst any) *apierror.APIError {
	return apierror.DecodeJSON(
		r,
		dst,
		apierror.WithStrictUnknownFields(),
		apierror.WithMaxBodyBytes(MaxJSONBodyBytes),
	)
}
