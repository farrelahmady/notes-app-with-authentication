# Hardening Sesi, Cookie, Autentikasi, dan Rahasia Backend

Dokumen ini mencatat audit dan keputusan teknis Task
`hardening-sesi-cookie-autentikasi-dan-kerahasiaan` pada Story
`hardening-keamanan-dan-ui-responsif`.

## Temuan audit

- **Cookie sesi**: atribut `Path=/`, `HttpOnly`, `SameSite=Lax`, `Max-Age`,
  `Expires`, dan `Secure` sudah sesuai kontrak. Penerbitan dan penghapusan
  cookie dipusatkan pada satu builder `sessionCookie` di
  `api/internal/auth/cookie.go` agar atribut login dan logout tidak dapat
  menyimpang.
- **Guard 401**: seluruh route `/api/v1/auth/me`, `/api/v1/auth/session`,
  `/api/v1/auth/logout`, dan `/api/v1/notes*` terdaftar di bawah middleware
  `auth.RequireSession`. Cookie absen, rusak, tidak dikenal, kedaluwarsa, dan
  sudah dicabut menghasilkan envelope JSON `401 UNAUTHENTICATED` yang sama
  dengan `Cache-Control: no-store` tanpa data atau cookie penghapus.
- **Password dan token**: password disimpan hanya sebagai hash Argon2id PHC
  (`$argon2id$v=19$m=19456,t=2,p=1$...`), token sesi opaque 32 byte acak, dan
  database hanya menyimpan digest SHA-256 token.
- **Logging**: belum ada request logger terpusat. `api/internal/logging`
  ditambahkan dengan middleware `RequestLogger` yang hanya mencatat metadata
  `request_id`, `method`, template `route`, `status`, dan `duration_ms`.
  Middleware tidak pernah menerima atau menulis URL/query mentah, header
  (`Authorization`, `Cookie`), body request/response, password, hash, atau
  token. `RequestLogger` membungkus `RecoverJSON` sehingga respons panic tetap
  tercatat dengan status 500 final.
- **DTO respons**: `UserPublic` hanya memuat `id` dan `email`; error envelope
  hanya memuat `code`, `message`, opsional `details` validasi aman, dan
  `requestId`. Tidak ada perubahan kontrak publik sehingga
  `docs/api/openapi.yaml` tidak perlu diubah.

## Konvensi reusable

- Semua cookie sesi wajib dibangun lewat `sessionCookie` di
  `api/internal/auth/cookie.go`; jangan menyusun `http.Cookie` baru di handler.
- Logger HTTP tidak boleh menerima header, query mentah, atau body. Jika
  metadata baru dibutuhkan, tambahkan field allowlist eksplisit di
  `logging.RequestLogger`, bukan menambahkan dump request.
- Test rahasia menangkap output `log` dan memeriksa seluruh respons API untuk
  memastikan password plaintext, hash Argon2id, token sesi, digest token,
  cookie, header `Authorization`, dan query sensitif tidak pernah bocor.

## Test regresi baru

- `api/internal/logging/request_logger_test.go`: memverifikasi format log aman,
  route template (termasuk parameter dan unmatched route), status implisit
  200, serta tidak adanya kebocoran path, query, header, atau body.
- `api/tests/secret_redaction_integration_test.go`: menjalankan alur nyata
  register → login dengan header sensitif → `/auth/me` → search catatan →
  logout → replay token → cookie palsu terhadap PostgreSQL nyata; memeriksa
  hash Argon2id di database, metadata log, dan tidak adanya rahasia pada log
  maupun respons.
- Tidak menduplikasi suite CRUD catatan, IDOR dua pengguna, atau matriks
  error Epic sebelumnya; test baru hanya menutup gap audit log dan proyeksi
  rahasia.
