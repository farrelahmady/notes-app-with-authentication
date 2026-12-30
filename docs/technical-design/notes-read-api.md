# Notes Read API

Task `notes-read-api` menambahkan endpoint baca catatan terproteksi di atas
kontrak `notes.Store` dari Task `notes-repository` tanpa menambah mekanisme
autentikasi, endpoint tulis, pencarian, pagination, atau UI.

## Routing dan handler

- `api/internal/notes/handler.go` menyediakan `notes.Handler` dengan method
  `List` dan `Get`, serta DTO respons `Note` (`id` dan `user_id` sebagai string
  desimal, `created_at`/`updated_at` RFC3339 UTC).
- `app.NewRouterWithConfig` mendaftarkan `GET /api/v1/notes` dan
  `GET /api/v1/notes/{id}` di dalam group `RequireSession` yang sama dengan
  endpoint auth terproteksi. Parameter opsional `notes.Store` mempertahankan
  konstruktor lama; `cmd/server` menyuntikkan `notes.NewPostgresStore(db)`.
- Handler mengambil `userID` hanya dari `auth.PrincipalFromContext` dan
  fail-closed 401 bila principal tidak ada. Middleware sesi menolak request
  tidak valid sebelum handler dipanggil, sehingga 401 terjadi sebelum parsing
  ID atau akses database.

## Kontrak respons

- List: 200 `{data: Note[], meta:{requestId}}`, hanya catatan milik sesi,
  urutan `updated_at DESC, id DESC`, dan selalu `[]` bila kosong.
- Detail: 200 `{data: Note, meta:{requestId}}` untuk pemilik; lookup selalu
  memakai pasangan `id` dan `userID` pada `notes.Store.Get`.
- ID path harus berupa bilangan bulat positif dalam rentang `int64`; format
  tidak valid, catatan tidak ada, dan catatan pengguna lain semuanya dipetakan
  ke 404 identik: `{"error":{"code":"NOT_FOUND","message":"Note not found",
  "requestId":"..."}}` tanpa `details` atau data catatan. Kode ini berbeda dari
  fallback router generik (`not_found`/`Resource not found.`) yang tetap
  dipertahankan untuk route yang tidak dikenal.
- Error database tak terduga dipetakan ke 500 `INTERNAL_ERROR` generik melalui
  `httpapi.WriteError`; detail hanya dicatat internal dengan requestId.
- Semua respons JSON memakai `Content-Type: application/json` dan
  `Cache-Control: no-store` untuk response terproteksi.

## OpenAPI dan pengujian

`docs/api/openapi.yaml` mendokumentasikan dua operasi GET, skema `Note`,
`NoteResponse`, `NoteListResponse`, respons 404 `NoteNotFound`, status
200/401/404/500, dan security scheme cookie `cookieAuth` yang sudah ada.

Pengujian terdiri dari unit test handler (`api/internal/notes/handler_test.go`)
untuk fail-closed 401, ID tidak valid tanpa lookup, 404 seragam, 500 generik,
dan array kosong; serta integration test PostgreSQL
(`api/tests/notes_read_api_integration_test.go`) untuk list kosong, isolasi dua
pengguna, detail pemilik, keseragaman 404, verifikasi langsung `notes.user_id`,
dan 401 untuk sesi hilang/unknown/revoked/expired pada kedua endpoint.
