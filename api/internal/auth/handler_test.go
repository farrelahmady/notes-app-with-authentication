package auth

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"peo.local/app/internal/apierror"
	"peo.local/app/internal/httpapi"
	"peo.local/app/internal/store"
)

const handlerTestRequestID = "0123456789abcdef0123456789abcdef"

type registerResponse struct {
	Data map[string]any `json:"data"`
	Meta struct {
		RequestID string `json:"requestId"`
	} `json:"meta"`
}

func newRegisterHandler(repo UserRepository) http.Handler {
	handler := NewHandler(NewService(repo))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r = r.WithContext(httpapi.WithRequestID(r.Context(), handlerTestRequestID))
		handler.Register(w, r)
	})
}

func TestHandlerRegisterSuccessResponse(t *testing.T) {
	repo := &fakeUserRepository{}
	handler := newRegisterHandler(repo)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/register",
		strings.NewReader(`{"email":"  User@Example.COM ","password":"s3cret-password"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()

	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201; body=%s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	if got := rec.Header().Values("Set-Cookie"); len(got) != 0 {
		t.Fatalf("Set-Cookie = %v, want none", got)
	}
	if got := rec.Header().Get(httpapi.RequestIDHeader); got != handlerTestRequestID {
		t.Fatalf("X-Request-ID = %q, want %q", got, handlerTestRequestID)
	}
	body := rec.Body.String()
	if strings.Contains(body, "s3cret-password") || strings.Contains(body, "$argon2id$") || strings.Contains(body, "password") {
		t.Fatalf("success body leaks credential material: %s", body)
	}
	var payload registerResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(payload.Data) != 2 || payload.Data["id"] != "42" || payload.Data["email"] != "user@example.com" {
		t.Fatalf("data = %#v, want only id=42 and normalized email", payload.Data)
	}
	if payload.Meta.RequestID != handlerTestRequestID {
		t.Fatalf("meta.requestId = %q, want %q", payload.Meta.RequestID, handlerTestRequestID)
	}
}

func TestHandlerRegisterErrorResponses(t *testing.T) {
	cases := []struct {
		name       string
		repo       *fakeUserRepository
		body       string
		wantStatus int
		wantCode   string
		wantDetail bool
	}{
		{
			name:       "validation",
			repo:       &fakeUserRepository{},
			body:       `{"email":"bad","password":"short-secret"}`,
			wantStatus: http.StatusBadRequest,
			wantCode:   apierror.CodeValidationError,
			wantDetail: true,
		},
		{
			name:       "malformed json",
			repo:       &fakeUserRepository{},
			body:       `{"email":"user@example.com","password":"short-secret"`,
			wantStatus: http.StatusBadRequest,
			wantCode:   apierror.CodeValidationError,
			wantDetail: true,
		},
		{
			name:       "duplicate",
			repo:       &fakeUserRepository{createErr: store.ErrEmailAlreadyExists},
			body:       `{"email":"user@example.com","password":"s3cret-password"}`,
			wantStatus: http.StatusConflict,
			wantCode:   apierror.CodeEmailAlreadyExists,
		},
		{
			name:       "internal",
			repo:       &fakeUserRepository{createErr: errors.New("SQL SELECT secret FROM users")},
			body:       `{"email":"user@example.com","password":"s3cret-password"}`,
			wantStatus: http.StatusInternalServerError,
			wantCode:   apierror.CodeInternalError,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			handler := newRegisterHandler(tc.repo)
			req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/register", strings.NewReader(tc.body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()

			handler.ServeHTTP(rec, req)

			if rec.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d; body=%s", rec.Code, tc.wantStatus, rec.Body.String())
			}
			if got := rec.Header().Get("Content-Type"); got != "application/json" {
				t.Fatalf("Content-Type = %q, want application/json", got)
			}
			if got := rec.Header().Get("Cache-Control"); got != "no-store" {
				t.Fatalf("Cache-Control = %q, want no-store", got)
			}
			if got := rec.Header().Values("Set-Cookie"); len(got) != 0 {
				t.Fatalf("Set-Cookie = %v, want none", got)
			}
			var envelope struct {
				Error map[string]any `json:"error"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &envelope); err != nil {
				t.Fatalf("decode error envelope: %v; body=%s", err, rec.Body.String())
			}
			if envelope.Error["code"] != tc.wantCode || envelope.Error["message"] == "" {
				t.Fatalf("error envelope = %#v, want code %q", envelope.Error, tc.wantCode)
			}
			if envelope.Error["requestId"] != handlerTestRequestID {
				t.Fatalf("error.requestId = %v, want %q", envelope.Error["requestId"], handlerTestRequestID)
			}
			_, hasDetails := envelope.Error["details"]
			if hasDetails != tc.wantDetail {
				t.Fatalf("details present = %v, want %v", hasDetails, tc.wantDetail)
			}
			body := rec.Body.String()
			for _, leaked := range []string{"s3cret-password", "short-secret", "SQL", "SELECT", "$argon2id$"} {
				if strings.Contains(body, leaked) {
					t.Fatalf("error body leaked %q: %s", leaked, body)
				}
			}
		})
	}
}
