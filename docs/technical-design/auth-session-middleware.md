# Auth Session Middleware

Task T-05 menambahkan fondasi middleware sesi opaque server-side dan konteks
principal untuk route chi terproteksi tanpa menambah endpoint, mengubah skema,
atau mengubah kontrak OpenAPI pada task ini.

## Alur

- `api/internal/auth/cookie.go` menjadi satu sumber nama cookie sesi
  (`SessionCookieName = "session"`) dan helper pembuatan cookie login yang sama
  seperti implementasi login. Nilai nama cookie harus cocok dengan security
  scheme `cookieAuth` pada `docs/api/openapi.yaml`.
- `api/internal/auth/session_repository.go` mendefinisikan
  `ActiveSessionRepository.FindActiveByTokenHash(ctx, tokenHash, now)`.
- `api/internal/store/sessions.go` mengimplementasikan lookup sesi aktif dengan
  query parameterized ke `sessions` yang di-join ke `users` berdasarkan
  `token_hash = hex(SHA-256(token))` dan `expires_at > now UTC`. Tidak ada baris
  yang cocok menghasilkan `store.ErrSessionNotFound`; kegagalan database lain
  menghasilkan `store.ErrInternal`.
- `api/internal/auth/middleware.go` menyediakan `RequireSession(sessions)` yang
  dapat dipasang pada grup route chi (`r.Group` + `r.Use`). Middleware membaca
  cookie sesi, menolak cookie tidak ada/kosong/terlalu panjang/rusak, token tidak
  dikenal, sesi dicabut, dan sesi kedaluwarsa dengan respons `401 UNAUTHORIZED`
  identik:
  `{"error":{"code":"UNAUTHORIZED","message":"Authentication required","requestId":"..."}}`
  tanpa details dan tanpa memanggil handler berikutnya.
- Kegagalan database pada lookup sesi diteruskan ke error handler global sebagai
  `500 INTERNAL_ERROR` generik, bukan disamarkan menjadi 401.
- `api/internal/auth/context.go` menyimpan `Principal{UserID, SessionID}` pada
  context request dengan typed unexported key dan menyediakan
  `PrincipalFromContext`. Token mentah dan hash token tidak pernah disimpan di
  context, dikembalikan dalam respons, atau dicatat ke log.

## Konvensi

- Token mentah hanya di-hash memakai `session.HashToken` (SHA-256 32 byte) yang
  sama dengan pembuatan sesi pada login; repository menerima digest, bukan token.
- Penanganan sesi tidak valid selalu memakai `httpapi.Unauthenticated()` agar
  code, message, dan ketiadaan details seragam.
- Handler terproteksi mengambil identitas pengguna hanya dari Principal context,
  bukan dari body, query, path, atau header buatan klien.

## Pengujian

`api/tests/session_middleware_integration_test.go` menguji middleware pada route
chi nyata dengan `httptest` dan PostgreSQL melalui `DATABASE_URL`: tanpa cookie,
cookie kosong/rusak/terlalu panjang, token tidak dikenal, sesi dicabut, sesi
kedaluwarsa, token aktif yang diubah, sesi aktif dengan Principal benar, serta
kegagalan database yang dipetakan ke 500. Test juga memverifikasi token mentah
dan digest tidak muncul pada respons maupun log dan bahwa
`FindActiveByTokenHash` memakai batas `expires_at > now`.
