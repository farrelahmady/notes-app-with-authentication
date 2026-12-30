# Rollout Error Envelope 400/401/404/409

Task `backend-error-rollout` menyelaraskan seluruh jalur error backend dengan
paket `api/internal/apierror` sebagai satu-satunya sumber envelope, kode, pesan,
constructor, decoder JSON, dan writer respons. Tidak ada perubahan skema
database, migrasi, cookie sesi, atau success envelope.

## Keputusan implementasi

- Handler auth (`register`, `login`, `logout`, `me`/`session`), handler catatan
  (`list`/search, `create`, `get`, `update`, `delete`), middleware
  `RequireSession`, decoder JSON, fallback router `NotFound`/`MethodNotAllowed`,
  dan `RecoverJSON` memakai `apierror` secara langsung.
- `apierror.DecodeJSON` adalah satu-satunya decoder JSON request:
  Content-Type harus `application/json` (charset boleh), body dibatasi 16 KiB,
  body kosong/malformed/non-objek/trailing/wrong type menjadi 400
  `VALIDATION_ERROR` dengan details aman (`body`, `contentType`, atau nama
  field). Auth memakai kebijakan strict unknown field; catatan memakai
  `WithIgnoreUnknownFields()` agar `id`/`user_id` tetap diabaikan.
- Validasi field auth dan catatan menghasilkan `details` bertipe
  `map[string]string` berisi pesan aman; nilai input mentah tidak pernah
  dimasukkan.
- Format ID catatan divalidasi lebih dulu secara seragam untuk GET/PUT/PATCH/
  DELETE. ID tidak valid (bukan bilangan desimal positif atau overflow)
  menghasilkan 400 `VALIDATION_ERROR` dengan `details.id`. ID valid yang tidak
  ada atau milik pengguna lain menghasilkan 404 `NOT_FOUND` yang identik.
- Semua kegagalan sesi (cookie hilang, kosong, malformed, oversized, tidak
  dikenal, dicabut/logout, kedaluwarsa) memakai `UNAUTHENTICATED` dengan pesan
  identik. Login kredensial salah memakai `INVALID_CREDENTIALS`. Email duplikat
  case-insensitive saat registrasi memakai 409 `EMAIL_ALREADY_EXISTS`.
- Detail internal (cause Go, SQL, stack trace) hanya dicatat di log server
  dengan `requestId`; body respons hanya kode/pesan/details aman.
- `docs/api/openapi.yaml` memakai `ErrorResponse` reusable dengan
  `additionalProperties: false`, `details` berupa map string ke string, enum
  kode kanonik, serta response reusable `BadRequest`, `Unauthenticated`,
  `InvalidCredentials`, `NotFound`, `EmailConflict`, `MethodNotAllowed`, dan
  `InternalServerError`.

## Pengujian

- `api/tests/error_contract_test.go` menguji matriks endpoint x status terhadap
  router chi dan PostgreSQL nyata via `DATABASE_URL`: validasi 400, Content-Type
  salah, body kosong/malformed, kredensial salah 401, duplikat email 409,
  seluruh kegagalan sesi 401 identik, ID invalid 400 seragam, 404 missing vs
  milik pengguna lain identik, rute `/api/v1` tidak dikenal 404 envelope,
  method tidak diizinkan 405 envelope, sanitasi detail internal 500, dan
  `requestId` pada body/header.
- Test lama yang mengunci details array, pesan Inggris, atau ID invalid 404
  diperbarui eksplisit ke kontrak envelope baru tanpa dihapus atau di-skip.
