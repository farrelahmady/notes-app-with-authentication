# Session and Note Ownership Hardening

Task `backend-session-ownership` menstandarkan penegakan sesi opaque
server-side, pencabutan sesi saat logout, dan isolasi kepemilikan catatan pada
API chi-golang.

## Sesi dan logout

- `api/migrations/000004_add_session_revocation_and_index.up.sql` menambahkan
  kolom nullable `sessions.revoked_at TIMESTAMPTZ` dan index komposit
  `sessions_user_id_expires_at_idx (user_id, expires_at)` tanpa DDL runtime.
- `api/internal/store/sessions.go` hanya mengembalikan sesi aktif lewat query
  `token_hash = $1 AND revoked_at IS NULL AND expires_at > $2`. Sesi tidak ada,
  token tidak valid, sudah dicabut, dan kedaluwarsa semuanya dipetakan ke
  `store.ErrSessionNotFound` sehingga middleware menolaknya dengan respons
  `401 UNAUTHENTICATED` JSON envelope (`message: "Authentication required"`).
- Logout memakai `RevokeByIDForUser` yang menjalankan
  `UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`
  sehingga hanya sesi Principal saat ini yang dicabut, sesi lain tetap aktif,
  dan pemanggilan berulang idempoten. Handler lalu mengirim cookie penghapus
  dengan atribut yang sama seperti cookie login dan merespons
  `204 No Content` tanpa body. Replay cookie lama selalu menghasilkan 401.
- Semua error 401/404 memakai error envelope JSON standar; kode yang
  dikontrakkan adalah `UNAUTHENTICATED` dan `NOT_FOUND`.

## Kepemilikan catatan

- Seluruh query catatan (`List`, `Search`, `Get`, `Update`, `Delete`) selalu
  memfilter `user_id` dari Principal sesi; tidak ada identitas pengguna yang
  diambil dari body, query, header, atau path.
- `GET`, `PUT`, `PATCH`, dan `DELETE` `/api/v1/notes/{id}` memakai lookup
  `id = $1 AND user_id = $2`. Catatan milik pengguna lain, catatan tidak ada,
  dan id tidak valid menghasilkan body `404 NOT_FOUND` / `"Note not found"`
  yang identik tanpa data atau metadata catatan. `PATCH` memakai semantik
  penggantian penuh yang sama dengan `PUT`.
- List dan pencarian (`GET /api/v1/notes?q=...`) hanya mengembalikan catatan
  milik sesi pengguna.

## Pengujian

`api/tests/two_users_session_test.go` menjalankan skenario PostgreSQL nyata
dengan dua pengguna dan cookie jar terisolasi: seluruh route terproteksi tanpa
sesi mengembalikan 401 envelope, akses lintas pemilik GET/PUT/PATCH/DELETE
menghasilkan 404 generik yang sama dengan catatan tidak ada, list/search
terisolasi, expiry deterministik melalui `UPDATE sessions.expires_at`, login
ulang membuat sesi baru yang valid, logout mencabut sesi lewat `revoked_at`,
dan replay cookie lama ditolak 401 di semua route terproteksi. Test memakai
`DATABASE_URL` nyata tanpa Docker dan tanpa endpoint bypass produksi.
