# Auth Register Endpoint

Task T-03 mendaftarkan endpoint publik `POST /api/v1/auth/register` di atas
primitif keamanan T-01, repository T-02, dan helper HTTP `st-01`.

## Alur

- `api/internal/auth/decode.go` menyediakan decoder JSON ketat reusable untuk
  register dan login: body maksimal 16 KiB, hanya satu objek JSON, menolak field
  tak dikenal dan tipe salah, serta memakai detail error yang tidak menggemakan
  nilai input. `DecodeCredentialsRequest` memakai bentuk `CredentialsRequest`
  yang sama untuk registrasi dan login.
- `api/internal/auth/service.go` memvalidasi dan menormalkan email
  (`TrimSpace` lalu lowercase), memvalidasi password 8–1024 rune dan maksimal
  4096 byte tanpa trim, lalu menghash password dengan Argon2id ber-salt acak.
  Email duplikat dari unique index PostgreSQL (`store.ErrEmailAlreadyExists`)
  dipetakan ke `409 EMAIL_ALREADY_EXISTS`; kegagalan lain menjadi
  `500 INTERNAL_ERROR` generik.
- `api/internal/auth/handler.go` menangani `POST /api/v1/auth/register`,
  menerapkan `Cache-Control: no-store` pada semua respons, mengembalikan `201`
  dengan amplop `{data:{id,email},meta:{requestId}}`, dan tidak membuat sesi,
  tidak menetapkan cookie, serta tidak pernah mengembalikan password, hash, atau
  token.
- `api/internal/app/router.go` merakit router chi dengan middleware requestId
  dan recovery, route health, serta route registrasi publik. `api/cmd/server`
  membuka PostgreSQL dari `DATABASE_URL` dan memakai router tersebut.

## Kontrak error

Kode error stabil untuk autentikasi: `VALIDATION_ERROR`,
`EMAIL_ALREADY_EXISTS`, dan `INTERNAL_ERROR` (serta `INVALID_CREDENTIALS`
untuk login pada task berikutnya). Semua error memakai amplop Core Standard
`{error:{code,message,details?,requestId}}` dengan `Content-Type:
application/json`; detail validasi tidak pernah memuat nilai input. Respons
sukses memakai `api/internal/httpapi.WriteSuccess`.

`docs/api/openapi.yaml` memuat path `/auth/register` di bawah server `/api/v1`
beserta schema `RegisterRequest`, `UserPublic`, `RegisterResponse`,
`ErrorResponse`, dan respons `201/400/409/500`.

## Pengujian

- Unit test decoder, service, handler, dan helper respons ada di
  `api/internal/auth` dan `api/internal/httpapi`.
- Integration test HTTP di `api/tests/register_integration_test.go` memakai
  router nyata (`api/internal/app.NewRouter`) dan PostgreSQL melalui
  `DATABASE_URL` dengan migration runner repo. Cakupannya: registrasi sukses
  tanpa sesi/cookie, validasi `400`, batas password 7/8, duplikat
  kapital/spasi, registrasi konkuren, hash Argon2id dengan salt unik, serta
  error internal generik.
