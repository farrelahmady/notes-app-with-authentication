# Auth Session Endpoints

Story ini menambahkan endpoint terproteksi `GET /api/v1/auth/session` dan
`POST /api/v1/auth/logout` di atas middleware sesi opaque dari Task sebelumnya.
Tidak ada perubahan skema atau migrasi baru.

## Alur

- `api/internal/app/router.go` mempertahankan `POST /api/v1/auth/register` dan
  `POST /api/v1/auth/login` pada grup publik tanpa middleware sesi. Endpoint
  `GET /api/v1/auth/session` dan `POST /api/v1/auth/logout` didaftarkan pada
  grup chi terpisah dengan `r.Use(auth.RequireSession(...))`, sehingga middleware
  yang sama dapat dipakai ulang oleh endpoint terproteksi berikutnya.
- `api/internal/auth/middleware.go` menandai semua respons route terproteksi
  dengan `Cache-Control: no-store`. Semua kondisi sesi tidak valid (tanpa
  cookie, kosong, rusak, terlalu panjang, token tidak dikenal, dicabut,
  kedaluwarsa) memakai `401 UNAUTHORIZED` dengan amplop identik tanpa details.
  Kegagalan database diteruskan sebagai `500 INTERNAL_ERROR` generik.
- `api/internal/store/users.go` menyediakan `GetPublicUserByID` yang hanya
  memilih kolom `id` dan `email`; password hash dan kolom audit tidak pernah
  di-query untuk respons status sesi. Record user yang hilang dipetakan ke 401
  umum, kegagalan database ke 500.
- `api/internal/store/sessions.go` menyediakan `DeleteByIDForUser` dengan
  `DELETE FROM sessions WHERE id = $1 AND user_id = $2`. Operasi ini hanya
  mencabut sesi dari Principal saat ini, tidak menyentuh sesi lain milik user
  yang sama maupun user lain, dan memperlakukan baris yang sudah hilang sebagai
  sukses idempoten. Kegagalan database menghasilkan 500 tanpa cookie penghapus.
- `api/internal/auth/session_handler.go` membaca identitas hanya dari
  `Principal` di context dan tidak pernah mengambil user/session ID dari query,
  body, header, atau path klien. Status sesi mengembalikan `200`
  `{data:{id,email},meta:{requestId}}` dengan `id` string. Logout mengembalikan
  `200 {data:null,meta:{requestId}}` dan mengirim satu `Set-Cookie` penghapus.
- `api/internal/auth/cookie.go` memusatkan `SessionCookieName` beserta Path dan
  Domain cookie. `ClearSessionCookie` mempertahankan nama, Path, dan Domain yang
  sama dengan cookie login, memakai Value kosong, `MaxAge=-1` (dirender sebagai
  `Max-Age=0`), `Expires` lampau, `HttpOnly`, `SameSite=Lax`, serta `Secure`
  bila request TLS/HTTPS atau `COOKIE_SECURE=true`.

## Kontrak

- `docs/api/openapi.yaml` memuat `GET /auth/session` dan `POST /auth/logout`
  dengan security requirement `cookieAuth` (cookie `session`), respons `200`
  non-sensitif, respons `401` seragam, respons `500` generik, dan header
  `Set-Cookie` penghapus (`ClearSessionCookie`) pada logout.
- `api/tests/session_auth_test.go` menguji terhadap PostgreSQL nyata melalui
  `DATABASE_URL`: semua varian sesi tidak valid ke status/logout, proyeksi
  `id`/`email` tanpa field sensitif, pengabaian parameter identitas klien,
  logout menghapus hanya sesi saat ini, atribut cookie penghapus termasuk
  `Secure` pada HTTPS/konfigurasi, reuse cookie lama menjadi 401, isolasi sesi
  user yang sama dan user lain, idempotensi delete, kegagalan database menjadi
  500 generik, serta register/login publik tetap dapat diakses tanpa cookie.
