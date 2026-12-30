# Auth Login Session Endpoint

Task T-04 menambahkan endpoint publik `POST /api/v1/auth/login` di atas
decoder auth T-03, primitif keamanan T-01, repository T-02, dan helper HTTP
`st-01`.

## Alur

- `api/internal/auth/service.go` memakai ulang validasi dan normalisasi email
  (`TrimSpace` lalu lowercase) serta validasi password tanpa trim. Service
  mencari user lewat `UserFinder.GetUserByEmail`, memverifikasi hash Argon2id,
  dan membuat sesi lewat `SessionRepository.CreateSession`. Bila user tidak
  ditemukan, service tetap memverifikasi password terhadap satu hash Argon2id
  dummy yang dibuat sekali per proses agar biaya waktunya mendekati kasus
  password salah. Email tidak terdaftar dan password salah sama-sama
  menghasilkan `401 INVALID_CREDENTIALS` dengan code dan message identik, tanpa
  details, tanpa cookie, dan tanpa baris `sessions` baru.
- Saat kredensial valid, service membuat token opaque 32 byte dari `crypto/rand`
  (base64url tanpa padding), menghitung SHA-256 token, lalu menyimpan hanya
  digest tersebut bersama `user_id` dan `expires_at = now UTC + SESSION_TTL`.
  Kegagalan insert sesi dipetakan ke `500 INTERNAL_ERROR` generik.
- `api/internal/auth/handler.go` menangani `POST /api/v1/auth/login` dengan
  decoder JSON ketat yang sama (maksimal 16 KiB, satu objek, tanpa field tak
  dikenal). Handler menerapkan `Cache-Control: no-store` pada semua respons,
  menetapkan cookie `session` hanya setelah insert sesi sukses, lalu menulis
  `200` dengan amplop `{data:{id,email},meta:{requestId}}`. Token tidak pernah
  muncul di body, log, atau pesan error.
- Cookie `session` memakai `Path=/`, `HttpOnly`, `SameSite=Lax`, tanpa `Domain`,
  `Max-Age` sebesar floor `SESSION_TTL` dalam detik, `Expires` sesuai
  `expires_at`, dan `Secure` hanya bila `COOKIE_SECURE=true`.
- `api/internal/app/router.go` menyediakan `NewRouterWithConfig` untuk
  konfigurasi sesi eksplisit; `NewRouter` memuat `SESSION_TTL` dan
  `COOKIE_SECURE` dari environment dengan fallback default. `api/cmd/server`
  memvalidasi konfigurasi saat startup dan gagal cepat bila nilainya invalid.
- `api/internal/httpapi/errors.go` menambahkan `InvalidCredentials()` (kode
  `INVALID_CREDENTIALS`, message generik) terpisah dari `Unauthenticated()`
  yang dipakai untuk sesi tidak valid pada route terproteksi di Story
  berikutnya.

## Kontrak

- `docs/api/openapi.yaml` memuat `POST /auth/login` (di bawah server `/api/v1`)
  dengan schema `LoginRequest`, `LoginResponse`, respons `200/400/401/500`,
  header `Set-Cookie` (`SessionCookie`), security scheme `cookieAuth`
  (`apiKey` in `cookie` bernama `session`), dan penanda endpoint publik
  `security: []`.
- `api/tests/login_integration_test.go` menguji alur nyata terhadap PostgreSQL
  melalui `DATABASE_URL`: login sukses dengan email ternormalisasi, amplop
  respons tanpa token, tepat satu baris sesi, token 256-bit opaque dan berbeda
  tiap login, penyimpanan SHA-256 hex di `sessions.token_hash`, `expires_at`
  sesuai TTL, atribut cookie `Secure` true/false, respons 401 identik tanpa
  cookie/sesi, validasi 400 tanpa sesi, serta kegagalan insert sesi menjadi 500
  generik tanpa cookie.
