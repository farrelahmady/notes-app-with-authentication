# Notes Integration Test Suite

Task `notes-integration-tests` menambahkan suite acceptance test integrasi untuk
API CRUD catatan (`/api/v1/notes`) tanpa mengubah alur autentikasi atau kontrak
produksi. Implementasi endpoint dan `docs/api/openapi.yaml` dari task sebelumnya
sudah memenuhi kontrak; seluruh skenario berikut lulus terhadap PostgreSQL nyata.

## Konvensi test

- File `api/tests/notes_api_integration_test.go` memakai helper integrasi yang
  sudah ada: `newStoreTestDB` membuat database PostgreSQL sementara per test dan
  menjalankan seluruh migrasi, `createNotesTestUser` memakai email unik berbasis
  `randomSuffix` dan mendaftarkan cleanup cascade lewat `cleanupUserByID`, serta
  `createNotesReadTestSession` membuat sesi opaque melalui repository sesi.
- Test tidak memakai Docker, layanan eksternal, atau urutan eksekusi global;
  setiap test memiliki database dan fixture sendiri sehingga deterministik dan
  aman dijalankan berulang (`go test ./... -count=2`).
- Respons 401 dan 404 dibandingkan setelah menormalkan `requestId` (satu-satunya
  field yang boleh berbeda), dan envelope diverifikasi hanya memuat kunci yang
  dikontrakkan tanpa `details`, data catatan, atau kebocoran internal.
- Kepemilikan diverifikasi langsung ke PostgreSQL (`SELECT user_id ...`) bukan
  hanya dari body respons.

## Cakupan acceptance

- `TestNotesAPIAcceptanceCRUDAndPersistenceIntegration`: list kosong `[]`,
  create 201 dengan title ter-trim/content verbatim, detail 200, update 200
  (replacement penuh, `created_at` tetap, `updated_at` maju), delete 200
  `{id}`, verifikasi baris PostgreSQL, dan lifecycle delete diikuti 404 untuk
  GET/PUT/DELETE.
- `TestNotesAPIAcceptanceValidationMatrixNoMutationIntegration`: matriks 400
  untuk JSON malformed/trailing/array/primitive/null/body kosong, title
  missing/empty/whitespace/Unicode-whitespace/null/tipe salah/NUL, content
  missing/null/tipe salah/NUL pada create dan update, dengan verifikasi jumlah
  baris dan isi baris baseline tidak berubah. Payload invalid dengan ID invalid
  tetap 400 sebelum lookup.
- `TestNotesAPIAcceptanceUnauthorizedFailClosedIntegration`: seluruh endpoint
  (GET/POST list/create, GET/PUT/DELETE detail dengan ID ada, tidak ada, dan
  tidak valid) menolak sesi tidak ada, tidak dikenal, kedaluwarsa, dicabut, dan
  token diubah dengan 401 identik sebelum lookup/mutasi, tanpa mengubah data.
- `TestNotesAPIAcceptanceTwoUserIDORAndUniform404Integration`: list hanya milik
  sesi, detail/update/delete lintas pengguna 404, baris korban tidak berubah,
  dan body 404 identik (mengabaikan `requestId`) untuk catatan pengguna lain,
  ID tidak ada, dan ID tidak valid di semua method.
- `TestNotesAPIAcceptanceOwnershipFromSessionPersistedInDatabaseIntegration`:
  payload `id`/`user_id` klien diabaikan; `notes.user_id` langsung diverifikasi
  non-null dan sama dengan pemilik sesi setelah create maupun update.
