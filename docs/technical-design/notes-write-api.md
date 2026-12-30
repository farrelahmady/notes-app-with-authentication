# Notes Write API

Task `notes-write-api` menambahkan endpoint mutasi catatan di atas `notes.Store`
dan handler baca yang sudah ada, tanpa mengubah alur autentikasi, skema, atau
mencakup pencarian/pagination/UI.

## Routing dan handler

- `api/internal/notes/request.go` menyediakan decoder satu objek JSON dengan
  pointer `*string` untuk `title` dan `content`, sehingga field yang hilang atau
  `null` terdeteksi sebagai `required`. Body malformed, trailing data, array,
  primitive, `null`, dan tipe salah menjadi 400 `VALIDATION_ERROR` dengan
  `details` `{field, code, message}` tanpa menggema nilai input.
- Field tak dikenal (termasuk `id` dan `user_id`) diabaikan; identitas dan
  kepemilikan selalu berasal dari sesi. `title` di-trim sebelum validasi dan
  penyimpanan, harus non-kosong; `content` wajib string, boleh kosong, dan tidak
  di-trim. Karakter NUL pada keduanya ditolak dengan kode detail `invalid_value`.
- `notes.Handler` menambahkan `Create` (`POST /api/v1/notes`, 201), `Update`
  (`PUT /api/v1/notes/{id}`, 200), dan `Delete` (`DELETE /api/v1/notes/{id}`,
  200 dengan `data:{id}`). Ketiganya didaftarkan di group `RequireSession` yang
  sama dengan endpoint baca/auth terproteksi.
- Principal sesi diperiksa lebih dulu sehingga 401 fail-closed terjadi sebelum
  decoding body atau parsing ID. Pada update, validasi payload dijalankan
  sebelum parsing ID/lookup/mutasi; payload invalid selalu 400 tanpa menulis.

## Isolasi dan kontrak respons

- Semua operasi memakai `user_id` dari principal dan repository membuat query
  dengan filter `id` dan `user_id` sekaligus; update/delete adalah statement
  atomik dengan `RETURNING`.
- Catatan tidak ada, milik pengguna lain, dan ID path tidak valid semuanya
  dipetakan ke 404 identik `NOT_FOUND` / `Note not found` tanpa `details`, data,
  atau petunjuk keberadaan. Hanya `requestId` yang boleh berbeda.
- Semua respons JSON memakai `Content-Type: application/json` dan
  `Cache-Control: no-store`; error tak terduga menjadi 500 generik tanpa
  membocorkan detail SQL.

## OpenAPI dan pengujian

- `docs/api/openapi.yaml` memuat operasi POST/PUT/DELETE, skema
  `NoteWriteRequest`, `NoteDeleteResponse`, respons `NoteValidationError`, serta
  status 201/200/400/401/404/500 dan security cookie `cookieAuth`.
- Unit test `api/internal/notes/handler_test.go` mencakup sukses, trimming,
  mass assignment, seluruh variasi validasi, urutan validasi update, 404
  seragam, 500 generik, dan 401 fail-closed.
- Integration test PostgreSQL `api/tests/notes_write_api_integration_test.go`
  mencakup lifecycle create/update/delete, verifikasi langsung `notes.user_id`,
  isolasi dua pengguna, keseragaman 404 PUT/DELETE, tidak adanya mutasi pada
  payload invalid/akses lintas pengguna, dan 401 untuk sesi tidak valid.
